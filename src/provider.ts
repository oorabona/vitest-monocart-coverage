import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CoverageMap } from 'istanbul-lib-coverage'
import libCoverage from 'istanbul-lib-coverage'
import type { ProxifiedModule } from 'magicast'
import { parseModule } from 'magicast'
import type {
  CoverageProvider,
  CoverageProviderModule,
  ReportContext,
  TestProject,
  Vitest,
} from 'vitest/node'
import { BaseCoverageProvider } from 'vitest/node'
import { resolveMonocartConfig } from './config.js'
import type { Logger } from './logger.js'
import { loggerFactory } from './logger.js'
import { MonocartReporter } from './reporter.js'
import type {
  MonocartCoverageOptions,
  ResolvedMonocartCoverageOptions,
  ScriptCoverageWithOffset,
} from './types.js'

// Module-level logger
// Will be initialized per-resolved config to honor logging level

// RawCoverage is also not exported, so we define a minimal version here
interface RawCoverage {
  result: ScriptCoverageWithOffset[]
}

/** Length of a script, known only when V8 reports its top-level function. */
function scriptLength({ functions }: ScriptCoverageWithOffset): number | undefined {
  return functions.find(
    ({ functionName, ranges }) => functionName === '' && ranges[0]?.startOffset === 0,
  )?.ranges[0]?.endOffset
}

/**
 * Find the full report of each script, to recognize it when a later test file in the same worker
 * reports only the functions it called.
 */
function indexCompleteScripts(
  entries: ScriptCoverageWithOffset[],
): (entry: ScriptCoverageWithOffset) => ScriptCoverageWithOffset | undefined {
  const key = ({ scriptId, url }: ScriptCoverageWithOffset) => `${scriptId} ${url}`
  const scripts = new Map<string, ScriptCoverageWithOffset | undefined>()
  for (const entry of entries) {
    const length = scriptLength(entry)
    if (length === undefined) {
      continue
    }
    const known = scripts.get(key(entry))
    // Workers number their scripts separately, so one id can name two texts of a file.
    const ambiguous = scripts.has(key(entry)) && (!known || scriptLength(known) !== length)
    scripts.set(key(entry), ambiguous ? undefined : entry)
  }
  return entry =>
    scriptLength(entry) === undefined && scripts.has(key(entry)) ? scripts.get(key(entry)) : entry
}

/**
 * Whether Vitest's module runner evaluated the script, so `code` is what V8 measured.
 *
 * Vitest looks `startOffset` up by file name, so another load of the same file can carry it too.
 */
function ranThroughVite(script: ScriptCoverageWithOffset, code: string): boolean {
  const { functions, startOffset = 0 } = script
  const length = scriptLength(script)
  // Vitest wraps the code in an unnamed function that opens before `startOffset` and ends the script.
  return (
    length !== undefined &&
    length > startOffset + code.length &&
    functions.some(
      ({ functionName, ranges: [range] }) =>
        functionName === '' &&
        range !== undefined &&
        range.startOffset > 0 &&
        range.startOffset < startOffset &&
        range.endOffset === length,
    )
  )
}

/**
 * Custom coverage provider that integrates Vitest's V8 coverage engine
 * with Monocart coverage reporting for enhanced visualization and features.
 *
 * The provider works by:
 * 1. Configuring Vitest to use V8 internally for data collection
 * 2. Receiving V8 coverage objects or paths to V8 coverage files
 * 3. Enriching V8 data with the sources and source maps used by Vitest
 * 4. Passing enriched data to Monocart for processing and report generation
 */

export class MonocartCoverageProvider extends BaseCoverageProvider implements CoverageProvider {
  name = 'v8' as const

  // Narrow the inherited `options` field to our resolved type for type-safe access
  declare options: ResolvedMonocartCoverageOptions

  private reporter?: MonocartReporter
  private logger: Logger = loggerFactory.getModuleLogger(import.meta.url)

  async initialize(ctx: Vitest): Promise<void> {
    // Align version with Vitest to prevent "mixed versions" warning
    // We're a V8 addon that enhances the existing V8 provider, not a replacement
    this.version = ctx.version

    this._initialize(ctx)
    this.ctx = ctx

    const coverageConfig = ctx.config.coverage

    // Extract customOptions from the coverage config (safely typed)
    const customOptions = {
      ...((coverageConfig as { customOptions?: Partial<MonocartCoverageOptions> }).customOptions ||
        {}),
    }

    const resolvedConfig = await resolveMonocartConfig(customOptions, ctx)
    // Logger level is already set by resolveMonocartConfig via loggerFactory.setLevel()
    const coveragePath = relative(resolvedConfig.outputDir, this.options.reportsDirectory)
    const sharesReportsDirectory =
      !isAbsolute(coveragePath) && coveragePath !== '..' && !coveragePath.startsWith(`..${sep}`)
    // Let Vitest clean the output when Monocart would also remove its worker files.
    this.reporter = await MonocartReporter.create(resolvedConfig, {
      clean: !sharesReportsDirectory,
    })

    // Configure Vitest to use V8 engine internally while we handle the reporting
    coverageConfig.provider = 'v8'
    delete (coverageConfig as any).customProviderModule

    this.options = {
      ...coverageConfig,
      reporter: [], // Disable built-in reporters since we handle reporting ourselves
    } as ResolvedMonocartCoverageOptions
  }

  createCoverageMap(): CoverageMap {
    return libCoverage.createCoverageMap({})
  }

  resolveOptions(): ResolvedMonocartCoverageOptions {
    return this.options
  }

  hasProvider(): boolean {
    return true
  }

  async generateCoverage(_reportContext: ReportContext): Promise<CoverageMap> {
    // The base provider writes Vitest 4's object payloads and reads Vitest 5's worker files.
    const entries: ScriptCoverageWithOffset[] = []
    await this.readCoverageFiles<RawCoverage>({
      onFileRead: ({ result }) => {
        for (const entry of result) {
          entries.push(entry)
        }
      },
      onFinished: async (project, environment) => {
        await this.addTransformedCoverage(entries, project, environment)
        entries.length = 0
      },
      onDebug: Object.assign(() => {}, { enabled: false }),
    })
    return this.createCoverageMap()
  }

  private async addTransformedCoverage(
    entries: ScriptCoverageWithOffset[],
    project: TestProject,
    environment: string,
  ): Promise<void> {
    const usesNodeRunner = project.config.experimental.viteModuleRunner === false
    const findScript = usesNodeRunner ? undefined : indexCompleteScripts(entries)

    const coverage = []
    for (const entry of entries) {
      if (!entry.url.startsWith('file:')) {
        continue
      }
      const filename = fileURLToPath(entry.url)
      if (!this.isIncluded(filename, project.config.root)) {
        continue
      }

      const script = findScript?.(entry)
      const transformed =
        usesNodeRunner || script?.startOffset
          ? await this.transformFile(filename, project, environment)
          : null
      if (!usesNodeRunner && !(script && transformed && ranThroughVite(script, transformed.code))) {
        const length = script && scriptLength(script)
        const source =
          length === undefined ? undefined : await readFile(filename, 'utf8').catch(() => undefined)
        // Node.js runs plain JavaScript as it is on disk. Any other text is unknown here.
        if (source !== undefined && source.length === length) {
          coverage.push({ ...entry, scriptOffset: 0, source })
        } else {
          this.logger.debug(`[provider] Left out ${entry.url}: the text that ran is unavailable`)
        }
        continue
      }
      if (!transformed) {
        continue
      }
      const { code, map } = transformed
      coverage.push({
        ...entry,
        scriptOffset: entry.startOffset ?? 0,
        source: code,
        // Vite's source paths are relative to the transformed module.
        sourceMap:
          map && 'sources' in map
            ? { ...map, sourceRoot: new URL('.', entry.url).href }
            : undefined,
      })
    }
    if (coverage.length > 0) {
      await this.reporter?.addCoverageData(coverage)
    }
  }

  /**
   * Generate Monocart reports directly with provided coverage data
   * This method can be called by browser provider to generate reports
   */
  async generateMonocartReports(coverageData: any[]): Promise<void> {
    if (!this.reporter) {
      this.logger.warn('[provider] Reporter not initialized for generateMonocartReports')
      return
    }

    try {
      this.logger.info(
        `[provider] generateMonocartReports: processing ${coverageData.length} coverage entries`,
      )

      // Add coverage data to reporter and generate reports immediately
      await this.reporter.addCoverageData(coverageData)
      await this.reporter.generateReport()

      this.logger.info(
        '[provider] Monocart reports generated successfully via generateMonocartReports',
      )
    } catch (error) {
      this.logger.error(
        `[provider] Failed to generate Monocart reports via generateMonocartReports: ${error}`,
      )
    }
  }

  /**
   * Generate final coverage reports when all tests have completed.
   */
  async reportCoverage(_coverage: unknown, reportContext: ReportContext): Promise<void> {
    const { allTestsRun } = reportContext

    try {
      if (allTestsRun && this.reporter) {
        await this.reporter.generateReport()
      }
    } catch (error) {
      this.logger.error(`Failed to generate final report: ${error}`)
    } finally {
      if (this.options.cleanOnRerun || !this.ctx.config.watch) {
        await this.cleanAfterRun()
      }
    }
  }

  /* v8 ignore next 3 - Edge case hard to test */
  async generateReports(_coverageMap: CoverageMap, _allTestsRun?: boolean): Promise<void> {
    // No-op: reports are generated in reportCoverage() to avoid double processing
  }

  /* v8 ignore next 5 - Edge case hard to test */
  async parseConfigModule(configFilePath: string): Promise<ProxifiedModule<any>> {
    return parseModule(
      await import('node:fs/promises').then(fs => fs.readFile(configFilePath, 'utf8')),
    )
  }
}

export const MonocartCoverageProviderModule: CoverageProviderModule = {
  getProvider(): CoverageProvider {
    return new MonocartCoverageProvider()
  },

  takeCoverage() {
    // Return empty object as we handle coverage data in onAfterSuiteRun
    return {}
  },
}

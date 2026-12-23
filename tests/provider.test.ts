import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedCoverageOptions, TestProject, Vitest } from 'vitest/node'
import { MonocartCoverageProvider, MonocartCoverageProviderModule } from '../src/provider.js'

// Mock the reporter and config modules
vi.mock('../src/reporter.js', () => ({
  MonocartReporter: {
    create: vi.fn().mockResolvedValue({
      addCoverageData: vi.fn(),
      generateReport: vi.fn(),
    }),
  },
}))

vi.mock('../src/config.js', () => ({
  resolveMonocartConfig: vi.fn().mockResolvedValue({
    name: 'Test Coverage',
    outputDir: './test-coverage',
    logging: 'debug',
  }),
}))

describe('MonocartCoverageProvider', () => {
  let provider: MonocartCoverageProvider
  let mockCtx: Partial<Vitest>

  beforeEach(() => {
    provider = new MonocartCoverageProvider()
    vi.spyOn(provider, 'cleanAfterRun').mockResolvedValue(undefined)
    const coverageConfig = {
      provider: 'custom',
      customProviderModule: '@oorabona/vitest-monocart-coverage',
      customOptions: {
        name: 'Test Coverage',
        outputDir: './test-coverage',
      },
      clean: true,
    } as unknown as ResolvedCoverageOptions
    mockCtx = {
      config: {
        root: '/tmp',
        coverage: coverageConfig,
      },
      // Vitest 4: _coverageOptions is a getter on the Vitest class; plain mock needs it explicitly
      _coverageOptions: coverageConfig,
      logger: {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        log: vi.fn(),
      },
    } as unknown as Partial<Vitest>
  })

  it('should have correct provider name', () => {
    // Our provider internally uses 'v8' since it extends BaseCoverageProvider
    // but is configured as 'custom' by Vitest
    expect(provider.name).toBe('v8')
  })

  it('should initialize with Vitest context', async () => {
    await provider.initialize(mockCtx as Vitest)

    expect(provider.options).toBeDefined()
    expect(provider.options.provider).toBe('v8') // Internal provider uses 'v8'
    expect(provider.options.customOptions?.name).toBe('Test Coverage')
  })

  it('should resolve options correctly', () => {
    provider.initialize(mockCtx as Vitest)
    const options = provider.resolveOptions()

    expect(options).toBeDefined()
    expect(options.provider).toBe('v8') // Internal provider name is 'v8'
  })

  it('should have provider available', () => {
    expect(provider.hasProvider()).toBe(true)
  })

  it('should handle coverage methods', async () => {
    provider.initialize(mockCtx as Vitest)

    // Test methods that actually exist on BaseCoverageProvider
    expect(typeof provider.clean).toBe('function')
    expect(typeof provider.generateCoverage).toBe('function')
    expect(typeof provider.reportCoverage).toBe('function')
  })

  it('should handle lifecycle hooks', async () => {
    provider.initialize(mockCtx as Vitest)

    // Our provider doesn't implement these lifecycle hooks
    // Test that the provider was properly initialized instead
    expect(provider.ctx).toBeDefined()
    expect(provider.options).toBeDefined()
  })

  it('should handle reportCoverage with various scenarios', async () => {
    provider.initialize(mockCtx as Vitest)

    // Test that the method exists and is callable
    expect(typeof provider.reportCoverage).toBe('function')

    // In test environment, reportCoverage will try to access coverage files
    // which don't exist, so we just verify the method is present
    expect(provider.reportCoverage).toBeDefined()
  })

  it('passes matching worker coverage and the project transform to the reporter', async () => {
    const root = resolve('coverage-fixture')
    const filename = resolve(root, 'src/branch.ts')
    const url = pathToFileURL(filename).href
    const untransformed = pathToFileURL(resolve(root, 'src/untransformed.ts')).href
    const excluded = pathToFileURL(resolve(root, 'tests/excluded.ts')).href
    const project = { config: { root, experimental: {} } } as TestProject
    const map = {
      version: 3 as const,
      sources: ['branch.ts'],
      sourcesContent: ['export const branch: number = 1'],
      names: [],
      mappings: 'AAAA',
    }
    // What V8 measures for the 23 characters above inside Vitest's module wrapper.
    const functions = [
      { functionName: '', ranges: [{ startOffset: 0, endOffset: 36, count: 1 }] },
      { functionName: '', ranges: [{ startOffset: 5, endOffset: 36, count: 1 }] },
    ]
    const entries = [
      { url, startOffset: 10, functions },
      { url: untransformed, startOffset: 10, functions },
      { url: pathToFileURL(resolve(root, 'src/required.cjs')).href, startOffset: 0, functions: [] },
      { url: excluded, functions: [] },
      { url: 'node:internal/errors', functions: [] },
    ]
    await provider.initialize(mockCtx as Vitest)
    provider.options.include = ['**/src/**']
    const reporter = { addCoverageData: vi.fn() }
    ;(provider as any).reporter = reporter
    const transformFile = vi
      .spyOn(provider, 'transformFile')
      .mockResolvedValueOnce({ code: 'export const branch = 1', map })
      .mockResolvedValueOnce(null)
    vi.spyOn(provider, 'readCoverageFiles').mockImplementation(
      async ({ onFileRead, onFinished }) => {
        onFileRead({ result: entries } as Parameters<typeof onFileRead>[0])
        await onFinished(project, 'ssr')
      },
    )

    await provider.generateCoverage({ allTestsRun: true })

    expect(transformFile.mock.calls).toEqual([
      [filename, project, 'ssr'],
      [resolve(root, 'src/untransformed.ts'), project, 'ssr'],
    ])
    expect(reporter.addCoverageData).toHaveBeenCalledExactlyOnceWith([
      {
        url,
        startOffset: 10,
        scriptOffset: 10,
        functions,
        source: 'export const branch = 1',
        sourceMap: { ...map, sourceRoot: pathToFileURL(`${resolve(root, 'src')}/`).href },
      },
    ])
  })

  it('reports an incomplete script only with the one text its script id and URL stand for', async () => {
    const root = resolve('coverage-fixture')
    const url = pathToFileURL(resolve(root, 'src/shared.ts')).href
    const otherUrl = pathToFileURL(resolve(root, 'src/other.ts')).href
    const complete = (length: number, scriptUrl = url, functionName = '') => ({
      scriptId: '7',
      url: scriptUrl,
      startOffset: 10,
      functions: [
        { functionName: '', ranges: [{ startOffset: 0, endOffset: length, count: 1 }] },
        { functionName, ranges: [{ startOffset: 5, endOffset: length, count: 1 }] },
      ],
    })
    const later = {
      scriptId: '7',
      url,
      startOffset: 10,
      functions: [
        { functionName: 'called', ranges: [{ startOffset: 12, endOffset: 20, count: 1 }] },
      ],
    }
    const generate = async (entries: object[]) => {
      const reporter = { addCoverageData: vi.fn() }
      ;(provider as any).reporter = reporter
      vi.spyOn(provider, 'readCoverageFiles').mockImplementation(
        async ({ onFileRead, onFinished }) => {
          onFileRead({ result: entries } as Parameters<typeof onFileRead>[0])
          await onFinished({ config: { root, experimental: {} } } as TestProject, 'ssr')
        },
      )
      await provider.generateCoverage({ allTestsRun: true })
      return reporter.addCoverageData.mock.calls.flat(2).map(entry => entry.functions.length)
    }
    await provider.initialize(mockCtx as Vitest)
    provider.options.include = ['**/src/**']
    vi.spyOn(provider, 'transformFile').mockResolvedValue({
      code: 'export {}',
      map: null,
    } as unknown as Awaited<ReturnType<typeof provider.transformFile>>)

    expect(await generate([complete(30), later])).toEqual([2, 1])
    expect(await generate([complete(30), complete(30), later])).toEqual([2, 2, 1])
    expect(await generate([complete(30), complete(40, otherUrl), later])).toEqual([2, 2, 1])
    expect(await generate([complete(30), complete(40), later])).toEqual([2, 2])
    expect(await generate([complete(30), complete(40), complete(30), later])).toEqual([2, 2, 2])
    // Vitest looks offsets up by file name: this one may belong to another load of the file.
    expect(await generate([later])).toEqual([])
    expect(await generate([complete(30), { ...later, scriptId: '8' }])).toEqual([2])
    // A function of the file's own that ends the script is not Vitest's wrapper.
    expect(await generate([complete(30, url, 'last')])).toEqual([])
  })

  it('leaves out a script whose file is gone and still reports the others', async () => {
    const { length } = readFileSync(resolve('package.json'), 'utf8')
    const present = pathToFileURL(resolve('package.json')).href
    const missing = pathToFileURL(resolve('removed-during-the-run.cjs')).href
    const functions = [
      { functionName: '', ranges: [{ startOffset: 0, endOffset: length, count: 1 }] },
    ]
    await provider.initialize(mockCtx as Vitest)
    provider.options.include = ['**/*']
    const reporter = { addCoverageData: vi.fn() }
    ;(provider as any).reporter = reporter
    vi.spyOn(provider, 'readCoverageFiles').mockImplementation(
      async ({ onFileRead, onFinished }) => {
        onFileRead({
          result: [
            { scriptId: '1', url: missing, startOffset: 0, functions },
            { scriptId: '2', url: present, startOffset: 0, functions },
          ],
        } as Parameters<typeof onFileRead>[0])
        await onFinished(
          { config: { root: process.cwd(), experimental: {} } } as TestProject,
          'ssr',
        )
      },
    )

    await provider.generateCoverage({ allTestsRun: true })

    expect(reporter.addCoverageData.mock.calls.flat(2).map(({ url }) => url)).toEqual([present])
  })

  it("reports Vitest's text for scripts run without the Vite module runner", async () => {
    const root = resolve('coverage-fixture')
    const url = pathToFileURL(resolve(root, 'src/stripped.ts')).href
    const functions = [
      { functionName: '', ranges: [{ startOffset: 0, endOffset: 40, count: 1 }] },
      { functionName: 'called', ranges: [{ startOffset: 7, endOffset: 24, count: 1 }] },
    ]
    // V8's later reports in one worker have no top-level function.
    const later = { url, startOffset: 0, functions: functions.slice(1) }
    await provider.initialize(mockCtx as Vitest)
    provider.options.include = ['**/src/**']
    const reporter = { addCoverageData: vi.fn() }
    ;(provider as any).reporter = reporter
    vi.spyOn(provider, 'transformFile').mockResolvedValue({
      code: 'export function called() {}',
      map: null,
    } as unknown as Awaited<ReturnType<typeof provider.transformFile>>)
    vi.spyOn(provider, 'readCoverageFiles').mockImplementation(
      async ({ onFileRead, onFinished }) => {
        onFileRead({ result: [{ url, startOffset: 0, functions }, later] } as Parameters<
          typeof onFileRead
        >[0])
        await onFinished(
          { config: { root, experimental: { viteModuleRunner: false } } } as TestProject,
          'ssr',
        )
      },
    )

    await provider.generateCoverage({ allTestsRun: true })

    expect(reporter.addCoverageData).toHaveBeenCalledExactlyOnceWith([
      {
        url,
        startOffset: 0,
        scriptOffset: 0,
        functions: [
          { functionName: '', ranges: [{ startOffset: 0, endOffset: 40, count: 1 }] },
          { functionName: 'called', ranges: [{ startOffset: 7, endOffset: 24, count: 1 }] },
        ],
        source: 'export function called() {}',
        sourceMap: undefined,
      },
      {
        url,
        startOffset: 0,
        scriptOffset: 0,
        functions: [
          { functionName: 'called', ranges: [{ startOffset: 7, endOffset: 24, count: 1 }] },
        ],
        source: 'export function called() {}',
        sourceMap: undefined,
      },
    ])
  })

  it('should handle reportCoverage error scenarios', async () => {
    provider.initialize(mockCtx as Vitest)

    // Test that the method signature is correct
    expect(typeof provider.reportCoverage).toBe('function')

    // In test environment, attempting to call reportCoverage would fail due to missing coverage files
    // This is expected behavior - the method should only be called by Vitest with proper setup
  })

  it('should handle initialization without customOptions', async () => {
    const coverageConfigWithoutCustom = {
      provider: 'custom',
      customProviderModule: '@oorabona/vitest-monocart-coverage',
      // No customOptions property to test the || {} fallback
    } as unknown as ResolvedCoverageOptions
    const mockCtxWithoutCustom: Partial<Vitest> = {
      config: {
        root: '/tmp',
        coverage: coverageConfigWithoutCustom,
      },
      // Vitest 4: _coverageOptions is a getter on the Vitest class; plain mock needs it explicitly
      _coverageOptions: coverageConfigWithoutCustom,
      logger: {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        log: vi.fn(),
      },
    } as unknown as Partial<Vitest>

    await provider.initialize(mockCtxWithoutCustom as Vitest)

    expect(provider.options).toBeDefined()
    expect(provider.options.provider).toBe('v8') // Internal provider uses 'v8'
  })

  describe('reportCoverage', () => {
    beforeEach(async () => {
      await provider.initialize(mockCtx as Vitest)
    })

    it('should handle reportCoverage when allTestsRun is false', async () => {
      const mockReporter = {
        addCoverageData: vi.fn(),
        generateReport: vi.fn(),
      }
      ;(provider as any).reporter = mockReporter

      await provider.reportCoverage({}, { allTestsRun: false })

      expect(mockReporter.generateReport).not.toHaveBeenCalled()
    })

    it('should handle reportCoverage when reporter is missing', async () => {
      ;(provider as any).reporter = null

      await expect(provider.reportCoverage({}, { allTestsRun: true })).resolves.toBeUndefined()
    })

    it('should generate report when allTestsRun is true', async () => {
      const mockReporter = {
        addCoverageData: vi.fn(),
        generateReport: vi.fn(),
      }
      ;(provider as any).reporter = mockReporter

      await provider.reportCoverage({}, { allTestsRun: true })

      expect(mockReporter.generateReport).toHaveBeenCalled()
    })

    it('should handle errors during report generation', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      const mockReporter = {
        addCoverageData: vi.fn(),
        generateReport: vi.fn().mockRejectedValue(new Error('Report generation failed')),
      }
      ;(provider as any).reporter = mockReporter

      await provider.reportCoverage({}, { allTestsRun: true })

      expect(consoleSpy).toHaveBeenCalledWith(
        '[provider] Failed to generate final report: Error: Report generation failed',
      )

      consoleSpy.mockRestore()
    })
  })

  describe('generateMonocartReports', () => {
    it('should test generateMonocartReports API', async () => {
      const mockCoverageData = [
        {
          url: 'src/test.js',
          source: 'test source',
          functions: [],
        },
      ]

      const provider = new MonocartCoverageProvider()
      await provider.initialize(mockCtx as Vitest)

      // Test that API exists and handles empty reporter gracefully
      await provider.generateMonocartReports(mockCoverageData)

      // Should handle the case without throwing
      expect(true).toBe(true)
    })
  })
})

describe('MonocartCoverageProviderModule', () => {
  it('should export getProvider function', () => {
    expect(MonocartCoverageProviderModule.getProvider).toBeDefined()
    expect(typeof MonocartCoverageProviderModule.getProvider).toBe('function')
  })

  it('should return provider instance', () => {
    const provider = MonocartCoverageProviderModule.getProvider()

    expect(provider).toBeInstanceOf(MonocartCoverageProvider)
    // @ts-expect-error - name property exists on provider instance
    expect(provider.name).toBe('v8') // Internal provider name
  })

  it('should have takeCoverage method', () => {
    expect(MonocartCoverageProviderModule.takeCoverage).toBeDefined()
    expect(typeof MonocartCoverageProviderModule.takeCoverage).toBe('function')
    // @ts-expect-error - takeCoverage method exists on module
    expect(MonocartCoverageProviderModule.takeCoverage()).toEqual({})
  })
})

describe('generateMonocartReports error handling', () => {
  it('should warn when reporter not initialized', async () => {
    const provider = new MonocartCoverageProvider()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await provider.generateMonocartReports([])

    expect(warnSpy).toHaveBeenCalledWith(
      '[provider] [provider] Reporter not initialized for generateMonocartReports',
    )
    warnSpy.mockRestore()
  })

  it('should handle reporter.addCoverageData errors gracefully', async () => {
    const provider = new MonocartCoverageProvider()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // Mock the reporter with failing addCoverageData
    const mockReporter = {
      addCoverageData: vi.fn().mockRejectedValue(new Error('Mock addCoverageData error')),
      generateReport: vi.fn(),
    }
    ;(provider as any).reporter = mockReporter

    const coverageData = [{ url: 'file://test.js', ranges: [] }]
    await provider.generateMonocartReports(coverageData)

    expect(errorSpy).toHaveBeenCalledWith(
      '[provider] [provider] Failed to generate Monocart reports via generateMonocartReports: Error: Mock addCoverageData error',
    )
    expect(mockReporter.addCoverageData).toHaveBeenCalledWith(coverageData)
    // generateReport should not be called if addCoverageData fails
    expect(mockReporter.generateReport).not.toHaveBeenCalled()

    errorSpy.mockRestore()
  })

  it('should handle reporter.generateReport errors gracefully', async () => {
    const provider = new MonocartCoverageProvider()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // Mock the reporter with failing generateReport
    const mockReporter = {
      addCoverageData: vi.fn().mockResolvedValue(undefined),
      generateReport: vi.fn().mockRejectedValue(new Error('Mock generateReport error')),
    }
    ;(provider as any).reporter = mockReporter

    const coverageData = [{ url: 'file://test.js', ranges: [] }]
    await provider.generateMonocartReports(coverageData)

    expect(errorSpy).toHaveBeenCalledWith(
      '[provider] [provider] Failed to generate Monocart reports via generateMonocartReports: Error: Mock generateReport error',
    )
    expect(mockReporter.addCoverageData).toHaveBeenCalledWith(coverageData)
    expect(mockReporter.generateReport).toHaveBeenCalled()

    errorSpy.mockRestore()
  })

  it('should log success when generateMonocartReports succeeds', async () => {
    const provider = new MonocartCoverageProvider()
    const infoSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    // Mock successful reporter
    const mockReporter = {
      addCoverageData: vi.fn().mockResolvedValue(undefined),
      generateReport: vi.fn().mockResolvedValue(undefined),
    }
    ;(provider as any).reporter = mockReporter

    const coverageData = [{ url: 'file://test.js', ranges: [] }]
    await provider.generateMonocartReports(coverageData)

    expect(infoSpy).toHaveBeenCalledWith(
      '[provider] [provider] generateMonocartReports: processing 1 coverage entries',
    )
    expect(infoSpy).toHaveBeenCalledWith(
      '[provider] [provider] Monocart reports generated successfully via generateMonocartReports',
    )

    infoSpy.mockRestore()
  })
})

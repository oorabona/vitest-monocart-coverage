# @oorabona/vitest-monocart-coverage

[![npm version](https://img.shields.io/npm/v/@oorabona/vitest-monocart-coverage.svg)](https://www.npmjs.com/package/@oorabona/vitest-monocart-coverage)
[![CI](https://github.com/oorabona/vitest-monocart-coverage/actions/workflows/ci.yml/badge.svg)](https://github.com/oorabona/vitest-monocart-coverage/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/oorabona/vitest-monocart-coverage/branch/main/graph/badge.svg)](https://codecov.io/gh/oorabona/vitest-monocart-coverage)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/%3C%2F%3E-TypeScript-%230074c1.svg)](http://www.typescriptlang.org/)
[![Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18.svg)](https://vitest.dev/)

A Vitest custom coverage provider that integrates Vitest's V8 coverage engine with [Monocart coverage reporting](https://github.com/cenfun/monocart-coverage-reports) for enhanced visualization and features.

The provider requires Node.js 22 or later. Building from source requires Node.js 22.18+ on the Node 22 line, 24.11+ on the Node 24 line, or 26 or later.

Architecturally speaking, it is not a full stack coverage provider but instead it sits on top of Vitest coverage-v8 package to enhance it by bridging it to Monocart.

## Features

- 🚀 **Direct V8 Integration**: Intercepts raw V8 coverage data before Istanbul conversion
- 📊 **Enhanced Reports**: Beautiful HTML reports with detailed coverage visualization
- 🎯 **Zero Data Loss**: Preserves V8-specific coverage information for every reported module
- 🔧 **Simple Configuration**: Single Vitest config, no extra setup required
- 📈 **Console Output**: Detailed coverage metrics in terminal
- ✅ **Configuration Validation**: Runtime validation of config files with clear error messages
- 🔄 **Multiple Config Formats**: Supports `.ts`, `.js`, `.mjs`, `.cjs`, and `.json` config files
- 🎨 **Auto-Discovery**: Automatically inherits Vitest's include/exclude patterns
- 🌐 **Browser Mode Support**: Works with @vitest/browser for frontend code coverage

## Self-Coverage (Dogfooding)

CI runs the native V8 provider with a 90% threshold for statements, branches,
functions, and lines. Monocart self-coverage generates HTML, LCOV, and console
reports. Threshold enforcement in the custom provider is tracked in
[#45](https://github.com/oorabona/vitest-monocart-coverage/issues/45).

Run locally:

```bash
pnpm test:coverage          # V8 provider, fast feedback
pnpm test:coverage:self:prod # Monocart self-coverage with HTML + lcov + console-details reports
```

Public dashboards: see the [![codecov](https://codecov.io/gh/oorabona/vitest-monocart-coverage/branch/main/graph/badge.svg)](https://codecov.io/gh/oorabona/vitest-monocart-coverage) badge above for live metrics tracked per commit on `main`.

## Why Choose Monocart over V8 Default?

Vitest's default V8 provider has coverage accuracy issues with exception handling and complex code paths. See our [detailed coverage comparison](./docs/coverage-comparison.md) that shows:

- **V8 Default**: 97.56% branch coverage (false negatives in exception paths)
- **Monocart**: 100% branch coverage (accurate real-world coverage)

Read the full analysis: **[Coverage Provider Comparison](./docs/coverage-comparison.md)**

## Architecture & Design Decisions

### V8-Only vs Dual-Mode Approach

This provider takes an **opinionated V8-only approach**, unlike some alternatives that support both V8 and Istanbul instrumentation. Here's our reasoning:

#### 🎯 **Our Choice: V8 + Post-Processing Enhancement**

```
Vitest V8 Engine → Raw Coverage Data → Source Map Enrichment → Monocart Reports
```

**Benefits:**

- ⚡ **Maximum Performance**: No code instrumentation overhead (~10% vs ~300% for Istanbul)<sup>[1](#ref1)</sup>
- 🧩 **Architectural Simplicity**: Single data path, fewer failure points
- 🚀 **Modern Approach**: Leverages V8's native capabilities with smart post-processing
- 📊 **Istanbul-Level Accuracy**: Since Vitest 3.2.0, V8 coverage uses AST-based remapping that "produces identical coverage reports to Istanbul"<sup>[2](#ref2)</sup>

#### 🔀 **Alternative: Dual-Mode (V8/Istanbul)**

Some providers offer runtime choice between V8 and Istanbul instrumentation:

```
Code → Istanbul Instrumentation → Modified Code → Coverage Collection
  OR
Code → V8 Native Collection → Raw Data Processing
```

**Trade-offs:**

- ✅ **User Choice**: Performance (V8) vs Maximum Precision (Istanbul)
- ❌ **Added Complexity**: Two codepaths to maintain and debug
- ❌ **Performance Cost**: Istanbul adds ~300% overhead when chosen<sup>[1](#ref1)</sup>

#### 💭 **Why V8-Only Works for Most Cases**

Modern V8 coverage with Vitest 3.2.0+ AST-based remapping achieves Istanbul-level accuracy<sup>[2](#ref2)</sup> for:

- Branch coverage in exception paths
- Complex conditional expressions
- Real-world TypeScript/JavaScript codebases
- Source map resolution in transformed code<sup>[3](#ref3)</sup>

**Istanbul instrumentation** becomes valuable primarily for:

- Non-V8 environments (Firefox, Bun)<sup>[2](#ref2)</sup>
- Edge cases in AST parsing of non-standard ECMAScript<sup>[4](#ref4)</sup>
- Specific compliance requirements where instrumentation is mandated

#### 🔮 **Future Evolution**

We remain **open to adding Istanbul support** if there's strong community demand, but our philosophy prioritizes:

1. **Performance by default** (V8)
2. **Simplicity in architecture**
3. **Excellence in the common case**

This approach serves 95% of use cases excellently while keeping the codebase maintainable and fast.

## Installation

```bash
npm install @oorabona/vitest-monocart-coverage
```

Use Vitest 4.1 or 5 and install the matching version of `@vitest/coverage-v8`.
For Chromium coverage, also install matching versions of `@vitest/browser` and
`@vitest/browser-playwright`.

## Quick Start

Add the provider to your `vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config'
import { withMonocartProvider } from '@oorabona/vitest-monocart-coverage'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    coverage: withMonocartProvider({
      outputDir: './coverage',
      reports: ['html', 'console-details', 'lcov'],
      name: 'My Project Coverage',
    }),
  },
})
```

That's it! Run `vitest --coverage` and you'll get enhanced coverage reports.

## Usage Modes

This provider supports both **Node.js** and **Browser** environments, allowing you to get comprehensive coverage for fullstack applications.

### Node.js Mode (Default)

Use the default import for Node.js tests (unit tests, API tests, etc.):

```ts
import { defineConfig } from 'vitest/config'
import { withMonocartProvider } from '@oorabona/vitest-monocart-coverage'

export default defineConfig({
  test: {
    environment: 'node',
    coverage: withMonocartProvider({
      outputDir: './coverage-node',
      reports: ['html', 'console-details', 'lcov'],
      name: 'Node.js Coverage',
    }),
  },
})
```

### Browser Mode

Use the browser import for frontend tests with `@vitest/browser`:

```ts
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'

export default defineConfig({
  test: {
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: 'chromium' }],
    },
    coverage: {
      provider: 'custom',
      customProviderModule: '@oorabona/vitest-monocart-coverage/browser',
      customOptions: {
        outputDir: './coverage-browser',
        reports: ['html', 'console-details', 'lcov'],
        name: 'Browser Coverage',
      },
    },
  },
})
```

### Fullstack Projects

For projects with both Node.js and browser code, you can use separate configurations:

```ts
// vitest.config.ts - Node.js tests
import { defineConfig } from 'vitest/config'
import { withMonocartProvider } from '@oorabona/vitest-monocart-coverage'

export default defineConfig({
  test: {
    include: ['tests/server/**/*.test.ts'],
    environment: 'node',
    coverage: withMonocartProvider({
      outputDir: './coverage-node',
      name: 'Server Coverage',
    }),
  },
})
```

```ts
// vitest.browser.config.ts - Browser tests
import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'

export default defineConfig({
  test: {
    include: ['tests/client/**/*.test.ts'],
    browser: {
      enabled: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
    },
    coverage: {
      provider: 'custom',
      customProviderModule: '@oorabona/vitest-monocart-coverage/browser',
      customOptions: {
        outputDir: './coverage-browser',
        name: 'Client Coverage',
      },
    },
  },
})
```

Run both configurations:

```bash
# Node.js tests
vitest --coverage

# Browser tests  
vitest --config vitest.browser.config.ts --coverage
```

## How It Works

This provider works by intercepting V8 coverage data and enriching it before passing to Monocart:

```mermaid
flowchart LR
    A[Vitest Tests] --> B[V8 Coverage Engine]
    B --> C[Provider Hook<br/>onAfterSuiteRun]
    C --> D[Data Enrichment<br/>+ Source Maps<br/>+ Source Code]
    D --> E[Monocart Reports]
    E --> F[HTML Reports]
    E --> G[Console Output]
    E --> H[LCOV Files]
    
    style A fill:#e1f5fe
    style E fill:#f3e5f5
    style F fill:#e8f5e8
    style G fill:#e8f5e8
    style H fill:#e8f5e8
```

**Key Steps:**

1. **Vitest Configuration**: Automatically sets V8 as coverage engine
2. **Data Interception**: Captures raw coverage before Istanbul transformation
3. **Source Enrichment**: Adds source code and maps from Vite's transform cache to the modules Vite ran
4. **Report Generation**: Delegates to Monocart for multiple output formats

## Advanced Configuration

### Custom Options

```ts
export default defineConfig({
  test: {
    coverage: withMonocartProvider({
      // Basic options
      name: 'My Project Coverage',
      outputDir: './coverage',
      reports: ['html', 'console-details', 'lcov'],

      // Advanced options
      sourcePath: 'src',
      sourceFilter: filePath => !filePath.includes('node_modules'),
      cleanCache: true,
      logging: 'info',

      // Callback after report generation
      onEnd: results => {
        console.log('Coverage complete!', results)
      },
    }),
  },
})
```

### External Configuration

You can also use external configuration files. The provider automatically searches for config files in this order:

1. `monocart.config.mjs`
2. `monocart.config.js`
3. `monocart.config.cjs`
4. `monocart.config.ts`
5. `monocart.config.json`

**monocart.config.ts:**

```ts
export default {
  name: 'My Project Coverage',
  outputDir: './coverage',
  reports: ['html', 'console-details'],
  logging: 'info',
  sourceFilter: (filePath: string) => {
    return !filePath.includes('test') && !filePath.includes('node_modules')
  },
  onEnd: results => {
    console.log(`Coverage complete! ${results.summary.statements.pct}% statements covered`)
  },
}
```

**monocart.config.json:**

```json
{
  "name": "JSON Config Example",
  "outputDir": "./coverage",
  "reports": ["html", "lcov"],
  "logging": "warn"
}
```

**vitest.config.ts:**

```ts
import { defineConfig } from 'vitest/config'
import { withMonocartProvider } from '@oorabona/vitest-monocart-coverage'

export default defineConfig({
  test: {
    coverage: withMonocartProvider(), // Will load config file automatically
  },
})
```

### Configuration Validation

The provider validates critical configuration properties at runtime:

- `outputDir` must be a string if provided
- `reports` must be an array if provided
- `sourceFilter` must be a function if provided
- `logging` must be one of: "debug", "info", "warn", "error"
- `onEnd` must be a function if provided

Invalid configurations will throw clear error messages indicating the expected type and actual value received.

## Configuration Options

All configuration options for the Monocart provider:

| Option         | Type       | Default                    | Description                                                                                                          |
| -------------- | ---------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `name`         | `string`   | "Vitest Monocart Coverage" | Name displayed in coverage reports                                                                                   |
| `outputDir`    | `string`   | "./coverage"               | Directory where reports will be generated                                                                            |
| `reports`      | `string[]` | ["v8", "console-details"]  | Report formats to generate                                                                                           |
| `lcov`         | `boolean`  | `true`                     | Generate LCOV format report                                                                                          |
| `sourcePath`   | `string`   | `undefined`                | Source path mapping for reports                                                                                      |
| `sourceFilter` | `function` | `undefined`                | Function to filter which files to include                                                                            |
| `cleanCache`   | `boolean`  | `true`                     | Clean cache before generating reports                                                                                |
| `logging`      | `string`   | "info"                     | Logging level: "debug", "info", "warn", "error"                                                                      |
| `css`          | `boolean`  | `false`                    | Reserved for browser CSS rule coverage ([issue #42](https://github.com/oorabona/vitest-monocart-coverage/issues/42)) |
| `onEnd`        | `function` | `undefined`                | Callback executed after report generation                                                                            |

## Report Types

Available report formats for the `reports` option:

- `'html'`: Interactive HTML report with line-by-line coverage
- `'console-details'`: Detailed console output with coverage metrics
- `'console-summary'`: Summary console output
- `'v8'`: Raw V8 coverage data
- `'lcov'`: LCOV format (also controlled by `lcov` option)

## Vitest Integration

The provider automatically inherits settings from your Vitest configuration:

- **Include/Exclude Patterns**: Uses Vitest's `coverage.include` and `coverage.exclude` for source filtering
- **Output Directory**: Uses Vitest's `coverage.reportsDirectory` if configured
- **Project Name**: Derives coverage name from Vitest's project name
- **Clean Cache**: Inherits from Vitest's `coverage.clean` setting

This ensures seamless integration with your existing Vitest setup while providing enhanced reporting capabilities.

## Important Notes

### Browser vs Node.js Mode Differences

| Feature          | Node.js Mode                         | Browser Mode                                                    |
| ---------------- | ------------------------------------ | --------------------------------------------------------------- |
| **Import**       | `@oorabona/vitest-monocart-coverage` | `@oorabona/vitest-monocart-coverage/browser`                    |
| **Environment**  | Node.js V8 engine                    | Chromium browser via CDP                                        |
| **Dependencies** | `@vitest/coverage-v8`                | `@vitest/browser` and `@vitest/browser-playwright` for Chromium |
| **Performance**  | Fastest                              | Slightly slower (browser startup)                               |
| **Use Cases**    | Unit tests, API tests, server code   | Component tests, UI integration, frontend code                  |

Browser reports track JavaScript execution. CSS rule coverage is tracked in
[issue #42](https://github.com/oorabona/vitest-monocart-coverage/issues/42).

### Code Run by Another Loader

V8 reports positions in the text that ran, but not the text. In Node.js mode, the provider infers the
text from the length and structure of the script V8 measured, and leaves the script out when it finds
no match:

| How the module was loaded                                                                                | In the report                       |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `import` in a test, through Vite                                                                         | Yes, with its original source       |
| By Node.js, for example with `require`, when the text that ran has the length of the file                | Yes, with the file as it is on disk |
| By a loader that changes the length, for example `tsx`, or Node.js itself for TypeScript                 | No                                  |
| `require` in Vitest's `vmThreads` and `vmForks` pools, or before coverage starts, for example `--import` | No                                  |

A loader that moves code without changing the length of the file is not detected. A file loaded in
several ways keeps the executions that can be reported. To cover a module that a test loads with
`tsx`, import it in a test through Vite. Set `logging: 'debug'` to list the scripts left out.

With Vitest's `experimental.viteModuleRunner: false`, coverage uses the text Vitest derives from
each file, and modules run by another loader are not detected.

## Documentation

- **[Coverage Provider Comparison](./docs/coverage-comparison.md)** - Detailed analysis of Monocart vs V8 default provider
- **[Release & CI Workflows](./docs/release-workflows.md)** - Complete guide to release processes and GitHub Actions

## Acknowledgments

This project was inspired by [cenfun/vitest-monocart-coverage](https://github.com/cenfun/vitest-monocart-coverage). Special thanks to cenfun for the original implementation and inspiration.

### Differences from Original

This implementation differs from the original in several key ways:

- **🔧 Enhanced Configuration**: Runtime validation, multiple config file formats support (`.ts`, `.js`, `.mjs`, `.cjs`, `.json`)
- **🎯 Auto-Discovery**: Automatic inheritance of Vitest's include/exclude patterns and settings
- **✅ Robust Error Handling**: Comprehensive validation with clear error messages and graceful fallbacks
- **📚 Modern Architecture**: Dispatch pattern for config loading, improved TypeScript support
- **🌐 Browser Mode Support**: Dual Node.js/Browser support with conditional exports
- **🛠️ Developer Experience**: Better logging, validation, and integration with Vitest ecosystem

## References

<a id="ref1"></a>**[1]** Vitest Code Coverage Documentation - Performance Comparison. _"The lead maintainer of Istanbul suggests 10% performance penalty for v8 vs 300% for Istanbul."_ Available at: [vitest.dev/guide/coverage](https://vitest.dev/guide/coverage)

<a id="ref2"></a>**[2]** Vitest Guide - AST-Based Coverage Remapping. _"Since v3.2.0 Vitest has used AST based coverage remapping for V8 coverage, which produces identical coverage reports to Istanbul. This allows users to have the speed of V8 coverage with accuracy of Istanbul coverage."_ Available at: [vitest.dev/guide/coverage](https://vitest.dev/guide/coverage)

<a id="ref3"></a>**[3]** Vitest Issue #5341 - Source Map Resolution Difference. _"Source map resolution difference between Istanbul and V8 coverage plugins."_ Available at: [github.com/vitest-dev/vitest/issues/5341](https://github.com/vitest-dev/vitest/issues/5341)

<a id="ref4"></a>**[4]** Monocart Coverage Reports Documentation. _"AST parsing issues happen when source code is not in standard ECMAScript (like TypeScript or JSX), requiring manual compilation of the source code for these files."_ Available at: [npmjs.com/package/monocart-coverage-reports](https://www.npmjs.com/package/monocart-coverage-reports)

## License

MIT

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { runWebsiteIntake } from '../lib/server/intake-service.ts';
import type { LLMProviderMode } from '../lib/contracts/intake.ts';

interface CliOptions {
  url?: string;
  provider: LLMProviderMode;
  maxPages: number;
  out?: string;
  compact: boolean;
  help: boolean;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help || !options.url) {
    printHelp();
    process.exit(options.help ? 0 : 1);
  }

  const result = await runWebsiteIntake(options.url, {
    providerMode: options.provider,
    maxPages: options.maxPages,
  });

  const json = options.compact ? JSON.stringify(result) : JSON.stringify(result, null, 2);
  if (options.out) {
    const outputPath = resolve(options.out);
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${json}\n`, 'utf8');
    console.error(`wrote intake result to ${outputPath}`);
  } else {
    process.stdout.write(`${json}\n`);
  }

  if (result.warnings.length > 0) {
    console.error(`warnings (${result.warnings.length}):`);
    for (const warning of result.warnings) console.error(`- ${warning}`);
  }
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    provider: 'lmstudio',
    maxPages: 3,
    compact: false,
    help: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--url') {
      options.url = args[++index];
    } else if (arg === '--provider') {
      const provider = args[++index];
      if (!['mock', 'lmstudio', 'disabled'].includes(provider)) {
        throw new Error(`invalid provider '${provider}'; expected mock, lmstudio, or disabled`);
      }
      options.provider = provider as LLMProviderMode;
    } else if (arg === '--max-pages') {
      options.maxPages = Number(args[++index]);
      if (!Number.isFinite(options.maxPages) || options.maxPages < 1) {
        throw new Error('--max-pages must be a positive number');
      }
    } else if (arg === '--out') {
      options.out = args[++index];
    } else if (arg === '--compact') {
      options.compact = true;
    } else {
      throw new Error(`unknown argument '${arg}'`);
    }
  }
  return options;
}

function printHelp(): void {
  process.stdout.write(`Usage: node scripts/backend-ingest.ts --url https://example.com [options]\n\nOptions:\n  --provider mock|lmstudio|disabled  LLM provider mode (default: lmstudio)\n  --max-pages n                      Max public pages to fetch, including root (default: 3)\n  --out path                         Write full JSON result to a file instead of stdout\n  --compact                          Print compact JSON\n  --help                             Show this help\n`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

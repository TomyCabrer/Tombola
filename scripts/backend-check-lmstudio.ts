import { checkLMStudioAvailability } from '../lib/llm/provider.ts';

const result = await checkLMStudioAvailability();
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
if (!result.available) process.exitCode = 1;

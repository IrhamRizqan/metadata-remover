export interface C2paParseResult {
  isC2pa: boolean;
  claimGenerator?: string;
  softwareAgent?: string;
  actions: string[];
  readableExcerpt: string;
}

const C2PA_MARKERS = ['c2pa', 'jumb', 'c2ma', 'c2cl', 'c2as', 'c2cs'];
const C2PA_ACTIONS = [
  'c2pa.created',
  'c2pa.edited',
  'c2pa.converted',
  'c2pa.placed',
  'trainedAlgorithmicMedia',
  'compositeWithTrainedAlgorithmicMedia',
];

function extractPrintableRuns(bytes: Uint8Array, maxScanBytes = 262144): string[] {
  const limit = Math.min(bytes.length, maxScanBytes);
  const runs: string[] = [];
  let current = '';

  for (let i = 0; i < limit; i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) {
      current += String.fromCharCode(b);
    } else {
      if (current.length >= 4) {
        runs.push(current);
      }
      current = '';
    }
  }
  if (current.length >= 4) {
    runs.push(current);
  }
  return runs;
}

function findValueAfterKey(runs: string[], keyPattern: RegExp): string | undefined {
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const match = keyPattern.exec(run);
    if (!match) continue;

    const afterKey = run.slice(match.index + match[0].length);
    const cleanedInline = afterKey
      .replace(/^[^A-Za-z0-9]+/, '')
      .split(/\.\.|c2pa\./i)[0]
      .trim();
    if (cleanedInline.length >= 3 && cleanedInline.length <= 120) {
      return cleanedInline;
    }

    if (i + 1 < runs.length) {
      const next = runs[i + 1].replace(/^[^A-Za-z0-9]+/, '').trim();
      if (next.length >= 3 && next.length <= 120 && !/^c2pa\./i.test(next)) {
        return next;
      }
    }
  }
  return undefined;
}

export function parseC2pa(bytes: Uint8Array): C2paParseResult {
  const runs = extractPrintableRuns(bytes);
  const joined = runs.join('\n');
  const lower = joined.toLowerCase();

  const isC2pa = C2PA_MARKERS.some((marker) => lower.includes(marker));
  if (!isC2pa) {
    return { isC2pa: false, actions: [], readableExcerpt: '' };
  }

  const claimGenerator = findValueAfterKey(runs, /claim_generator(?:_info)?/i);
  const softwareAgent = findValueAfterKey(runs, /softwareAgent/i);
  const actions = C2PA_ACTIONS.filter((a) => lower.includes(a.toLowerCase()));

  const summaryLines: string[] = [];
  if (claimGenerator) summaryLines.push(`Claim Generator: ${claimGenerator}`);
  if (softwareAgent) summaryLines.push(`Software Agent: ${softwareAgent}`);
  if (actions.length > 0) summaryLines.push(`Assertions/Actions: ${actions.join(', ')}`);
  if (summaryLines.length === 0) {
    const previewTokens = runs
      .filter((r) => /c2pa|jumb|openai|adobe|google|firefly|midjourney|trained/i.test(r))
      .slice(0, 8);
    if (previewTokens.length > 0) {
      summaryLines.push(`Detected markers: ${previewTokens.join(' · ')}`);
    } else {
      summaryLines.push('JUMBF / C2PA Content Credentials box detected');
    }
  }

  return {
    isC2pa: true,
    claimGenerator,
    softwareAgent,
    actions,
    readableExcerpt: summaryLines.join('\n'),
  };
}

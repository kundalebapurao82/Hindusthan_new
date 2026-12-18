interface SizeSortKey {
  group: number;
  subGroup: number;
  primary: number;
  secondary: number;
  rawUpper: string;
}

const CUP_OR_APPAREL_RANK: Record<string, number> = {
  XXXS: 1,
  '3XS': 1,
  XXS: 2,
  '2XS': 2,
  XS: 3,
  S: 4,
  M: 5,
  L: 6,
  XL: 7,
  '1XL': 7,
  XXL: 8,
  '2XL': 8,
  XXXL: 9,
  '3XL': 9,
  XXXXL: 10,
  '4XL': 10,
  '5XL': 11,
  '6XL': 12,
  AA: 20,
  A: 21,
  B: 22,
  C: 23,
  D: 24,
  DD: 25,
  E: 26,
  EE: 27,
  F: 28,
  G: 29,
  H: 30,
};

function parseApparelRank(upper: string): number | null {
  if (upper === 'S') return 4;
  if (upper === 'M') return 5;
  if (upper === 'L') return 6;

  const xSmallerMatch = /^(X+)S$/.exec(upper);
  if (xSmallerMatch) {
    return 4 - xSmallerMatch[1].length;
  }

  const numXsMatch = /^(\d+)XS$/.exec(upper);
  if (numXsMatch) {
    return 4 - Number(numXsMatch[1]);
  }

  const xLargerMatch = /^(X+)L$/.exec(upper);
  if (xLargerMatch) {
    return 6 + xLargerMatch[1].length;
  }

  const numXlMatch = /^(\d+)XL$/.exec(upper);
  if (numXlMatch) {
    return 6 + Number(numXlMatch[1]);
  }

  return null;
}

function getSecondaryRank(suffix: string): number {
  const cleaned = suffix.replace(/^[\s/-]+/, '').trim().toUpperCase();
  if (!cleaned) return 0;
  if (cleaned in CUP_OR_APPAREL_RANK) {
    return CUP_OR_APPAREL_RANK[cleaned];
  }
  const apparelRank = parseApparelRank(cleaned);
  if (apparelRank !== null) return apparelRank;
  const numMatch = /^(\d+(?:\.\d+)?)/.exec(cleaned);
  if (numMatch) {
    return 100 + Number(numMatch[1]);
  }
  return 1000;
}

function classifySize(raw: string): SizeSortKey {
  const upper = raw.trim().toUpperCase().replace(/\s+/g, ' ');

  if (
    upper === 'FREE' ||
    upper === 'FREE SIZE' ||
    upper === 'FREESIZE' ||
    upper === 'FS' ||
    upper === 'ONE SIZE' ||
    upper === 'ONESIZE' ||
    upper === 'OS' ||
    upper === 'OTH' ||
    upper === 'OTHER'
  ) {
    return { group: 3, subGroup: 0, primary: 0, secondary: 0, rawUpper: upper };
  }

  // Month ranges e.g. 0-6M, 6-12M, 3M
  const monthMatch = /^(\d+(?:\.\d+)?)\s*(?:-\s*(\d+(?:\.\d+)?))?\s*M(?:O|TH|ONTHS?)?$/.exec(upper);
  if (monthMatch) {
    return {
      group: 0,
      subGroup: 0,
      primary: Number(monthMatch[1]),
      secondary: monthMatch[2] ? Number(monthMatch[2]) : 0,
      rawUpper: upper,
    };
  }

  // Year ranges e.g. 1-2Y, 2-3Y, 10-12Y, 4YR
  const yearMatch = /^(\d+(?:\.\d+)?)\s*(?:-\s*(\d+(?:\.\d+)?))?\s*Y(?:R|RS|EAR|EARS)?$/.exec(upper);
  if (yearMatch) {
    return {
      group: 0,
      subGroup: 1,
      primary: Number(yearMatch[1]),
      secondary: yearMatch[2] ? Number(yearMatch[2]) : 0,
      rawUpper: upper,
    };
  }

  // Standard apparel sizes e.g. XXS, 2XS, XS, S, M, L, XL, 2XL, XXL, 3XL, 4XL
  const apparelRank = parseApparelRank(upper);
  if (apparelRank !== null) {
    return {
      group: 1,
      subGroup: 0,
      primary: apparelRank,
      secondary: 0,
      rawUpper: upper,
    };
  }

  // Pure numeric or numeric-leading sizes e.g. 22, 24, 28/XS, 32/M, 34C, 34 B
  const numericLeadMatch = /^(\d+(?:\.\d+)?)(?:\s*(?:"|IN|CM))?(?:([\s/-].*|[A-Z]+))?$/.exec(upper);
  if (numericLeadMatch) {
    const suffix = numericLeadMatch[2] ?? '';
    return {
      group: 0,
      subGroup: 2,
      primary: Number(numericLeadMatch[1]),
      secondary: getSecondaryRank(suffix),
      rawUpper: upper,
    };
  }

  return { group: 2, subGroup: 0, primary: 0, secondary: 0, rawUpper: upper };
}

export function compareSizeLabels(a: string, b: string): number {
  const ka = classifySize(a);
  const kb = classifySize(b);

  if (ka.group !== kb.group) return ka.group - kb.group;
  if (ka.subGroup !== kb.subGroup) return ka.subGroup - kb.subGroup;
  if (ka.primary !== kb.primary) return ka.primary - kb.primary;
  if (ka.secondary !== kb.secondary) return ka.secondary - kb.secondary;

  return ka.rawUpper.localeCompare(kb.rawUpper, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function sortSizeLabels(sizes: string[]): string[] {
  return [...sizes].sort(compareSizeLabels);
}

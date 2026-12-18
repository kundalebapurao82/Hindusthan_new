import { normalizeStateName } from '../services/billingCalc';

/** GST state codes (first two digits of a GSTIN) used to print "Place of Supply: 27-Maharashtra". */
export const GST_STATE_CODES: Record<string, string> = {
  'Jammu and Kashmir': '01',
  'Himachal Pradesh': '02',
  Punjab: '03',
  Chandigarh: '04',
  Uttarakhand: '05',
  Haryana: '06',
  Delhi: '07',
  Rajasthan: '08',
  'Uttar Pradesh': '09',
  Bihar: '10',
  Sikkim: '11',
  'Arunachal Pradesh': '12',
  Nagaland: '13',
  Manipur: '14',
  Mizoram: '15',
  Tripura: '16',
  Meghalaya: '17',
  Assam: '18',
  'West Bengal': '19',
  Jharkhand: '20',
  Odisha: '21',
  Chhattisgarh: '22',
  'Madhya Pradesh': '23',
  Gujarat: '24',
  'Dadra and Nagar Haveli and Daman and Diu': '26',
  Maharashtra: '27',
  Karnataka: '29',
  Goa: '30',
  Lakshadweep: '31',
  Kerala: '32',
  'Tamil Nadu': '33',
  Puducherry: '34',
  'Andaman and Nicobar Islands': '35',
  Telangana: '36',
  'Andhra Pradesh': '37',
  Ladakh: '38',
};

const byNormalized = new Map(
  Object.entries(GST_STATE_CODES).map(([name, code]) => [normalizeStateName(name), { name, code }])
);

export function stateCodeOf(state: string | null | undefined): string | null {
  return byNormalized.get(normalizeStateName(state))?.code ?? null;
}

export function canonicalStateName(state: string | null | undefined): string {
  return byNormalized.get(normalizeStateName(state))?.name ?? String(state ?? '').trim();
}

export function isKnownGstState(state: string | null | undefined): boolean {
  return byNormalized.has(normalizeStateName(state));
}

/** "27-Maharashtra" (or just the name if the state code is unknown). */
export function formatPlaceOfSupply(state: string | null | undefined): string {
  const name = canonicalStateName(state);
  const code = stateCodeOf(name);
  return code ? `${code}-${name}` : name;
}

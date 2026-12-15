export function parseCsvRecords(content: string): Array<Record<string, string>> {
  const clean = content.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  const records: Array<Record<string, string>> = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 1 && row[0] === '') continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = row[c] ?? '';
    }
    records.push(obj);
  }
  return records;
}

export function normalizeGeoKey(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

const ZONE_CANONICAL_ALIASES: Record<string, string> = {
  northshewa: 'North shoa',
  northshoa: 'North shoa',
  bunobedel: 'Buno Bedele',
  bunobedele: 'Buno Bedele',
  eastwollegga: 'East Wollega',
  eastwollega: 'East Wollega',
  southwesthewa: 'south West Shewa',
  southwestshewa: 'south West Shewa',
  arsi: 'Arsi Zone',
  arsizone: 'Arsi Zone',
  ambotown: 'AmboTown',
  holetatown: 'Holeta town',
};

const WOREDA_CANONICAL_ALIASES: Record<string, string> = {
  chewaka: 'Chawaqa',
  mako: 'Makoo',
  adamitulujidocombolcha: 'Adami Tulu Jido Kombolicha',
  harolimu: 'Haro Limu',
  limu: 'Limmu',
  gobyseyo: 'Gobu sayo',
  jimaarjo: 'Jimma arjo',
  sebaboru: 'Saba Boru',
  horobulluk: 'Horo Buluk',
  derra: 'Dera',
  girarjaeso: 'Girar Jarso',
  hidebuabote: 'Hidabu Abote',
  kuyyuu: 'Kuyu',
  warajarso: 'Wera Jarso',
  wachale: 'Wuchale',
  yayagulele: 'Yaya Gulale',
  berek: 'Berek Woreda',
  mulo: 'Mulo Woreda',
  sululta: 'sululta woreda',
  negellearsirural: 'Negele Arsi Rural',
  abunagindeberet: 'Abuna Gindebert',
  adeaberga: 'Adea berga',
  bakkotibe: 'Bako Tibe',
  direenchini: 'Dire Inchinni',
  elfeta: 'Ilfata',
  iluugelan: 'Ilu Gelan',
  metawelkite: 'Meta Wekite',
  shanankolu: 'Shenan Kolu',
};

export function resolveCanonicalZoneName(rawZone: string): string {
  const trimmed = rawZone.trim();
  const key = normalizeGeoKey(trimmed);
  return ZONE_CANONICAL_ALIASES[key] ?? trimmed;
}

export function resolveCanonicalWoredaName(rawWoreda: string): string {
  const trimmed = rawWoreda.trim();
  const key = normalizeGeoKey(trimmed);
  return WOREDA_CANONICAL_ALIASES[key] ?? trimmed;
}

/**
 * Cambodian address normaliser. Rules (docs/address-handling.md):
 * - every field has a source; a field with no source is null, never guessed
 * - house number and postcode only from the object's own OSM tags
 * - street: the object's own addr:street, else the street Nominatim attaches it to
 * - village: an OSM village/hamlet in Nominatim's address, unless it is a mis-tagged commune or district
 * - commune / district / province: official boundaries (COD-AB) via admin.lookup, never Nominatim's keys
 */
export type Lang = 'km' | 'en';
export type UnitType = 'capital' | 'province' | 'khan' | 'krong' | 'srok' | 'sangkat' | 'khum';

/** A row of admin.lookup(lon, lat, tolerance). */
export interface AdminLookupRow {
  level: number;
  pcode: string;
  code: number | null;
  name_en: string | null;
  name_km: string | null;
  unit_type: UnitType | null;
  source_id: string;
  distance_m: number;
}

export interface OwnAddressTags {
  housenumber?: string | null;
  street?: string | null;
  postcode?: string | null;
}

export interface AdminUnit {
  /** Name in the requested language; the English name when no Khmer name is known. */
  name: string;
  nameEn: string | null;
  nameKm: string | null;
  type: UnitType | null;
  /** Khan, Sangkat, … / ខណ្ឌ, សង្កាត់, … ; null when the type is unknown. */
  typeLabel: string | null;
  /** National (NCDD) code, e.g. 120201. */
  code: number | null;
  /** COD-AB pcode, e.g. KHM.003.004.001. */
  pcode: string;
  /** 0 inside the official polygon; otherwise how far outside (simplified coastline/riverbanks). */
  distanceM: number;
}

export interface Address {
  houseNumber: string | null;
  street: string | null;
  village: string | null;
  commune: AdminUnit | null;
  district: AdminUnit | null;
  province: AdminUnit | null;
  postalCode: string | null;
  country: string;
  countryCode: 'KH';
  /** The non-null parts joined in the usual order for the language. */
  formatted: string;
}

export type FieldSource = 'osm' | 'cod-ab' | null;
export interface AddressSources {
  houseNumber: FieldSource;
  street: FieldSource;
  village: FieldSource;
  commune: FieldSource;
  district: FieldSource;
  province: FieldSource;
  postalCode: FieldSource;
}

export const TYPE_LABELS: Record<UnitType, { en: string; km: string }> = {
  capital: { en: 'Capital', km: 'រាជធានី' },
  province: { en: 'Province', km: 'ខេត្ត' },
  khan: { en: 'Khan', km: 'ខណ្ឌ' },
  krong: { en: 'Krong', km: 'ក្រុង' },
  srok: { en: 'Srok', km: 'ស្រុក' },
  sangkat: { en: 'Sangkat', km: 'សង្កាត់' },
  khum: { en: 'Khum', km: 'ឃុំ' }
};

const NOT_A_VILLAGE = /^\s*(sangkat|khum|khan|krong|srok|សង្កាត់|ឃុំ|ខណ្ឌ|ក្រុង|ស្រុក)/iu;
const POSTCODE = /^\d{5,6}$/;
const clean = (s: string | null | undefined) => {
  const t = s?.normalize('NFC').replace(/[​-‍﻿]/g, '').trim();
  return t ? t : null;
};

export function toAdminUnit(row: AdminLookupRow, lang: Lang): AdminUnit | null {
  const nameEn = clean(row.name_en);
  const nameKm = clean(row.name_km);
  const name = (lang === 'km' ? (nameKm ?? nameEn) : (nameEn ?? nameKm)) ?? null;
  if (!name) return null;
  return {
    name,
    nameEn,
    nameKm,
    type: row.unit_type,
    typeLabel: row.unit_type ? TYPE_LABELS[row.unit_type][lang] : null,
    code: row.code,
    pcode: row.pcode,
    distanceM: Math.round(row.distance_m)
  };
}

function village(nominatimAddress: Record<string, string> | null | undefined): string | null {
  if (!nominatimAddress) return null;
  for (const key of ['village', 'hamlet']) {
    const v = clean(nominatimAddress[key]);
    if (v && !NOT_A_VILLAGE.test(v)) return v;
  }
  return null;
}

/** "Sangkat Boeng Keng Kang Ti Muoy" / "សង្កាត់បឹងកេងកងទី១"; the capital and provinces by name only in English. */
function unitText(u: AdminUnit, lang: Lang, level: number): string {
  if (!u.typeLabel) return u.name;
  if (lang === 'km') return u.nameKm ? `${u.typeLabel}${u.name}` : `${u.typeLabel} ${u.name}`;
  return level === 1 ? u.name : `${u.typeLabel} ${u.name}`;
}

export function formatAddress(a: Omit<Address, 'formatted'>, lang: Lang): string {
  const parts: string[] = [];
  if (lang === 'km') {
    if (a.houseNumber) parts.push(`ផ្ទះលេខ ${a.houseNumber}`);
    if (a.street) parts.push(a.street);
    if (a.village) parts.push(a.village);
    if (a.commune) parts.push(unitText(a.commune, lang, 3));
    if (a.district) parts.push(unitText(a.district, lang, 2));
    if (a.province) parts.push(unitText(a.province, lang, 1));
    if (a.postalCode) parts.push(a.postalCode);
    parts.push(a.country);
    return parts.join(' ');
  }
  if (a.houseNumber && a.street) parts.push(`${a.houseNumber} ${a.street}`);
  else {
    if (a.houseNumber) parts.push(`#${a.houseNumber}`);
    if (a.street) parts.push(a.street);
  }
  if (a.village) parts.push(a.village);
  if (a.commune) parts.push(unitText(a.commune, lang, 3));
  if (a.district) parts.push(unitText(a.district, lang, 2));
  if (a.province) parts.push(unitText(a.province, lang, 1));
  parts.push(a.postalCode ? `${a.country} ${a.postalCode}` : a.country);
  return parts.join(', ');
}

export interface NormalizeInput {
  lang: Lang;
  /** Nominatim's `address` object for the result (used for street and village only). */
  nominatimAddress?: Record<string, string> | null;
  /** The OSM object's own addr:* tags (Nominatim /details → addresstags, housenumber). */
  ownTags?: OwnAddressTags | null;
  /** admin.lookup rows for the result's point. */
  admin: AdminLookupRow[];
}

export function normalizeAddress(input: NormalizeInput): { address: Address; sources: AddressSources } {
  const { lang, nominatimAddress, ownTags, admin } = input;
  const unit = (level: number) => {
    const row = admin.find(r => r.level === level);
    return row ? toAdminUnit(row, lang) : null;
  };
  const houseNumber = clean(ownTags?.housenumber);
  const street = clean(ownTags?.street) ?? clean(nominatimAddress?.['road']);
  const postcode = clean(ownTags?.postcode);
  const postalCode = postcode && POSTCODE.test(postcode) ? postcode : null;
  const v = village(nominatimAddress);
  const commune = unit(3);
  const district = unit(2);
  const province = unit(1);

  const base = {
    houseNumber,
    street,
    village: v,
    commune,
    district,
    province,
    postalCode,
    country: lang === 'km' ? 'កម្ពុជា' : 'Cambodia',
    countryCode: 'KH' as const
  };
  return {
    address: { ...base, formatted: formatAddress(base, lang) },
    sources: {
      houseNumber: houseNumber ? 'osm' : null,
      street: street ? 'osm' : null,
      village: v ? 'osm' : null,
      commune: commune ? 'cod-ab' : null,
      district: district ? 'cod-ab' : null,
      province: province ? 'cod-ab' : null,
      postalCode: postalCode ? 'osm' : null
    }
  };
}

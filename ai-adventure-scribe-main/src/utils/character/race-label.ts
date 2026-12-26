/** Subraces whose name stands without the race: a player says "Drow", not "Drow Elf". */
const OWN_NAME = /^(?:drow|eladrin|shadar-kai|duergar|custom lineage)$/i;

/** #2373: what a hero is called on a sheet or in a list: "High Elf", not "Elf". */
export function raceLabel(race?: string | null, subrace?: string | null): string {
  const kin = race?.trim() ?? '';
  const name = subrace?.replace(/\(.*\)/, '').trim() ?? '';
  if (!name || name.toLowerCase() === `standard ${kin}`.toLowerCase()) return kin;
  if (OWN_NAME.test(name) || name.toLowerCase().includes(kin.toLowerCase())) return name;
  return `${name} ${kin}`;
}

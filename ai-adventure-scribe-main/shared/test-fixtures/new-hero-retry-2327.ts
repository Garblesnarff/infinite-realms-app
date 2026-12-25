/**
 * #2327: the create body of a wizard hero, with the id that the wizard keeps for a second try. The
 * client test asserts that both tries send it; the server test sends it two times.
 */
export const NEW_HERO_BODY = {
  name: 'Zoë D’Arc',
  race: 'Human',
  subrace: 'Standard Human',
  class: 'Fighter',
  background: 'Acolyte',
  level: 1,
  personality_notes:
    '{"gender":"female","traits":[],"ideals":[],"bonds":[],"flaws":[],"inspiration":false,"lastInspiration":null,"inspirationHistory":[]}',
} as const;

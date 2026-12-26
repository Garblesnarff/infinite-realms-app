const cellsOf = (row: string): string[] =>
  row
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => cell.trim());

const isTableRule = (line = ''): boolean => /^\|[\s|:-]+$/.test(line);

/**
 * #2271: the SRD catalog writes its rules in Markdown. A player reads plain text: no stars, no
 * heading signs, a list with dots, and each row of a table as one line ("Tiny: HP 20, AC 18").
 */
export function plainSpellText(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  let columns: string[] = [];
  let plain = '';
  let lastWasRow = false;
  lines.forEach((line, index) => {
    if (isTableRule(line)) return;
    let isRow = true;
    let shown = line;
    if (line.startsWith('|')) {
      const [first, ...rest] = cellsOf(line);
      if (isTableRule(lines[index + 1])) {
        columns = rest;
        lastWasRow = false;
        if (rest.length > 1) return;
      }
      const values = rest.map((cell, column) => {
        const value = cell === '--' ? 'none' : cell;
        return rest.length > 1 ? `${columns[column]} ${value}` : value;
      });
      shown = `${first}: ${values.join(', ')}`;
    } else if (line.startsWith('- ')) {
      shown = `• ${line.slice(2)}`;
    } else {
      isRow = line.startsWith('• ');
      shown = line.replace(/^#+ /, '');
    }
    shown = shown.replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1').replace(/--/g, '—');
    if (plain) plain += isRow && lastWasRow ? '\n' : '\n\n';
    plain += shown;
    lastWasRow = isRow;
  });
  return plain;
}

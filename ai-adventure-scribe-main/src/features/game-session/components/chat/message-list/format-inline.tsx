import type { ReactNode } from 'react';

/** Single-asterisk emphasis, the same marks the DM paragraph path renders. */
export const formatInline = (line: string): ReactNode[] => {
  const nodes: ReactNode[] = [];
  const regex = /\*(.+?)\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(line)) !== null) {
    const [fullMatch, inner] = match;
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    nodes.push(
      <em
        key={`em-${match.index}-${inner}`}
        className="font-medium italic text-infinite-purple-light"
      >
        {inner}
      </em>,
    );
    lastIndex = match.index + fullMatch.length;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }

  return nodes.length ? nodes : [line];
};

/** One chronicle state for a completed session. Writing wins over a ready row. */
export function chroniclePhase(session: {
  session_chronicles?: Array<{ status: string }> | null;
}): 'writing' | 'ready' | 'offer' {
  const statuses = session.session_chronicles?.map((chronicle) => chronicle.status) ?? [];
  if (statuses.includes('generating')) return 'writing';
  if (statuses.includes('ready')) return 'ready';
  return 'offer';
}

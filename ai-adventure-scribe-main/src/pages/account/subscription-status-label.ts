const labels: Readonly<Record<string, string>> = {
  active: 'Active',
  trialing: 'Trial',
  past_due: 'Payment past due',
  incomplete: 'Payment setup incomplete',
  incomplete_expired: 'Payment setup expired',
  unpaid: 'Unpaid',
  paused: 'Paused',
  canceled: 'Canceled',
};

export function subscriptionStatusLabel(status: string): string {
  return Object.prototype.hasOwnProperty.call(labels, status)
    ? labels[status]
    : 'Status unavailable';
}

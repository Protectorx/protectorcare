/**
 * Invoice money the way the server works it out (20261224220400_invoices_payments_server.sql): each
 * line rounded to the cent, half away from zero, as Postgres round(x, 2) does.
 */

/** Dollars to whole cents, half away from zero, past float noise (1.005 is 101 cents, as in Postgres). */
export function roundCents(dollars: number): number {
  const cents = Number((Math.abs(dollars) * 100).toPrecision(12));
  return Math.sign(dollars) * Math.round(cents) || 0;
}

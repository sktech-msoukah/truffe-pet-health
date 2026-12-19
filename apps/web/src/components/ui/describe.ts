/** Joins the ids of the hint/error elements that exist, for `aria-describedby`. */
export function describedBy(...ids: (string | false | null | undefined)[]): string | undefined {
  const joined = ids.filter(Boolean).join(' ');
  return joined || undefined;
}

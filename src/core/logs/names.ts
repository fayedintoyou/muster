/** A spell's name without its rank. Some logs carry "(Rank N)" on a name and some don't, so names are matched on this. */
export const plainName = (name: string) => name.replace(/ \(Rank \d+\)$/, '');

// Logs differ in whether an ability's name carries its spell rank: "Sunder Armor" in one, "Sunder Armor (Rank 5)" in
// another. Two readings are matched, and an ability is shown, without it. Pure: no React, DOM or Worker APIs.

/** An ability's name without a trailing " (Rank N)". */
export const plainName = (name: string): string => name.replace(/ \(Rank \d+\)$/, '');

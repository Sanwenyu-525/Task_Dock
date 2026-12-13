// One collator per runtime keeps numeric ordering without constructing one on every comparison.
export const catalogNaturalOrder = new Intl.Collator(undefined, { numeric: true }).compare;

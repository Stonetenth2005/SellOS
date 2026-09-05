/**
 * All monetary amount fields are stored as integers in the smallest unit of
 * whichever currency applies to that document (e.g. paise for INR) — never as
 * floating-point major-unit values. See docs/data-model.md.
 */
export const integerMinorUnitsValidator = {
  validator: Number.isInteger,
  message: (props: { path: string }) => `${props.path} must be an integer number of minor currency units`,
};

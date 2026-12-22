/** muster's mark: four windows, two of them lit. */
export function Mark() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="mark">
      <path fill="#8a5a2b" d="M0 0h7v7H0z" />
      <path fill="var(--lamp)" d="M9 0h7v7H9zM0 9h7v7H0z" />
      <path fill="var(--wall-3)" d="M9 9h7v7H9z" />
    </svg>
  );
}

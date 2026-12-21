// One way to show that something failed: a line that says what, and how to go on.
export function ErrorBanner({ message }: { message: string }) {
  return (
    <div role="alert" className="alert alert-error">
      <span>{message}</span>
    </div>
  );
}

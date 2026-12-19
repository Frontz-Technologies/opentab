// Shared post-submit error banner for auth pages. role="alert" so screen
// readers announce the message on render.

interface FormErrorProps {
  message: string;
}

export function FormError({ message }: FormErrorProps) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="p-4 rounded-xl bg-error/10 text-error text-sm mb-6"
    >
      {message}
    </div>
  );
}

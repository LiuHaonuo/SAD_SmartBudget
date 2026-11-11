export default function Toast({ toast }) {
  if (!toast) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-1/2 z-50 flex justify-center">
      <div className="animate-fadeIn rounded-xl bg-slate-900/85 px-5 py-2.5 text-sm text-white shadow-float">
        {toast.message}
      </div>
    </div>
  );
}

export default function Success() {
  return (
    <div className="mx-auto max-w-lg space-y-4 py-16 text-center">
      <h1 className="text-2xl font-bold">Thank you — your order is confirmed</h1>
      <p className="text-neutral-600">We&apos;ve emailed your receipt. Use order tracking with your order number and email to follow your delivery.</p>
      <a href="/track" className="btn-primary inline-block">Track your order</a>
    </div>
  );
}

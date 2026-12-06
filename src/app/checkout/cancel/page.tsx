export default function Cancel() {
  return (
    <div className="mx-auto max-w-lg space-y-4 py-16 text-center">
      <h1 className="text-2xl font-bold">Checkout cancelled</h1>
      <p className="text-neutral-600">Your cart is still saved.</p>
      <a href="/cart" className="btn-primary inline-block">Return to cart</a>
    </div>
  );
}

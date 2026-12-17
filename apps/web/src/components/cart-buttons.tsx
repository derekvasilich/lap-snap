import Link from 'next/link';
import { addToCartAction } from '@/app/cart/actions';

/** Adds photos to the cart, or links to the cart once they're all in it. */
export function AddToCart({
  photoIds,
  inCart,
  label,
  className = 'w-full rounded-lg bg-brand py-3 font-semibold text-white hover:bg-brand-dark',
}: {
  photoIds: string[];
  inCart: ReadonlySet<string>;
  label: string;
  className?: string;
}) {
  if (photoIds.length === 0) return null;
  if (photoIds.every((id) => inCart.has(id))) {
    return (
      <Link href="/cart" className={`block text-center ${className}`}>
        ✓ In your cart · View cart
      </Link>
    );
  }
  return (
    <form action={addToCartAction}>
      {photoIds.map((id) => (
        <input key={id} type="hidden" name="photoId" value={id} />
      ))}
      <button type="submit" className={className}>
        {label}
      </button>
    </form>
  );
}

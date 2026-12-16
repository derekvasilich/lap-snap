import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="py-16 text-center">
      <h1 className="text-3xl font-black">Not found</h1>
      <p className="mt-2 text-zinc-600">That page, race or rider doesn&apos;t exist.</p>
      <Link href="/" className="mt-6 inline-block font-semibold text-brand hover:underline">
        Back to LapSnap
      </Link>
    </div>
  );
}

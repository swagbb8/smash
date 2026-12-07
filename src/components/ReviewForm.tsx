import { submitReviewAction } from "@/app/actions";
import { REVIEW_LIMITS } from "@/lib/reviews/service";

export function ReviewForm({ slug }: { slug: string }) {
  return (
    <form action={submitReviewAction} className="space-y-2 rounded-xl border p-4 text-sm">
      <input type="hidden" name="slug" value={slug} />
      <p className="font-semibold">Write a review</p>
      <select name="rating" required defaultValue="5" className="w-full rounded border px-3 py-2" aria-label="Rating">
        {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} star{n === 1 ? "" : "s"}</option>)}
      </select>
      <input name="title" required maxLength={REVIEW_LIMITS.titleMax} placeholder="Title" className="w-full rounded border px-3 py-2" />
      <textarea name="body" required maxLength={REVIEW_LIMITS.bodyMax} rows={4} placeholder="What did you think?" className="w-full rounded border px-3 py-2" />
      <button className="btn-primary w-full">Post review</button>
    </form>
  );
}

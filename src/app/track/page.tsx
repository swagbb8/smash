import { TrackForm } from "./TrackForm";

// The lookup runs in a server action (POST), so the order number and email are never placed in the URL.
export default function TrackPage() {
  return <TrackForm />;
}

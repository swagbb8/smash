#!/usr/bin/env bash
# SMASH on Google Cloud Run: one script, run once in Google Cloud Shell (works in Safari on an iPhone).
#   1. Open https://shell.cloud.google.com/?show=terminal
#   2. Paste:  git clone https://github.com/swagbb8/smash && cd smash && bash deploy/cloudrun/setup.sh
# It asks for each secret without showing what you type, stores them in Secret Manager, builds the existing
# Dockerfile with Cloud Build, deploys with min 0 / max 2 instances, adds one Cloud Scheduler job for the cron
# endpoint, and prints the budget page. Re-running it is safe: it updates instead of duplicating.
# Free tiers are generous but Google can change them, and usage past them is billed: set the budget alert.
set -euo pipefail

REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-smash}"
PROJECT="$(gcloud config get-value project 2>/dev/null || true)"
if [ -z "$PROJECT" ]; then read -rp "Google Cloud project ID: " PROJECT; gcloud config set project "$PROJECT"; fi

echo "Turning on the needed Google APIs (one time)..."
gcloud services enable run.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com cloudscheduler.googleapis.com artifactregistry.googleapis.com --quiet

put_secret() { # name, prompt; skips if it already exists and the answer is empty
  local name="$1" prompt="$2" value
  read -rsp "$prompt (leave empty to keep the current one): " value; echo
  if [ -z "$value" ]; then gcloud secrets describe "$name" >/dev/null 2>&1 || { echo "  $name is required"; exit 1; }; return; fi
  if gcloud secrets describe "$name" >/dev/null 2>&1; then printf '%s' "$value" | gcloud secrets versions add "$name" --data-file=- >/dev/null
  else printf '%s' "$value" | gcloud secrets create "$name" --replication-policy=automatic --data-file=- >/dev/null; fi
  echo "  $name saved"
}
put_secret DATABASE_URL "Neon connection string"
put_secret DIRECT_DATABASE_URL "Neon DIRECT connection string for migrations (Neon > Connect > turn Connection pooling off)"
# Must be the SAME key the current host uses: it decrypts supplier credentials already saved in the database.
# Never make a new one here.
put_secret SECRETS_KEY "SECRETS_KEY (copy it exactly from the current host settings; do not make a new one)"
put_secret ADMIN_PASSWORD "Admin password"
put_secret STRIPE_SECRET_KEY "Stripe secret key (sk_test_... until you go live)"
# The webhook signing secret only exists after the endpoint does, so it is a placeholder on the first run.
if ! gcloud secrets describe STRIPE_WEBHOOK_SECRET >/dev/null 2>&1; then
  printf 'not-set-yet' | gcloud secrets create STRIPE_WEBHOOK_SECRET --replication-policy=automatic --data-file=- >/dev/null
  echo "  STRIPE_WEBHOOK_SECRET placeholder created (set it after the endpoint exists; see the end of this script)"
fi
if ! gcloud secrets describe CRON_SECRET >/dev/null 2>&1; then
  head -c 48 /dev/urandom | base64 | tr -d '/+=' | head -c 48 | gcloud secrets create CRON_SECRET --replication-policy=automatic --data-file=- >/dev/null
  echo "  CRON_SECRET generated"
fi

# Database migrations, with the direct (unpooled) connection, after showing which database it is.
DB_HOST="$(gcloud secrets versions access latest --secret=DIRECT_DATABASE_URL | sed -E 's#^[a-z]+://[^@]*@([^/:?]+).*#\1#')"
read -rp "Apply database migrations to ${DB_HOST}? Type yes: " OK_MIGRATE
if [ "$OK_MIGRATE" = "yes" ]; then
  DATABASE_URL="$(gcloud secrets versions access latest --secret=DIRECT_DATABASE_URL)" npx --yes prisma@6.19.0 migrate deploy
else
  echo "  Skipped migrations."
fi

# Dedicated runtime identity that can read only the secrets the site needs (not the migration connection).
RUNTIME_SA="smash-runtime@${PROJECT}.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$RUNTIME_SA" >/dev/null 2>&1 || gcloud iam service-accounts create smash-runtime --display-name="SMASH runtime" --quiet
for s in DATABASE_URL SECRETS_KEY ADMIN_PASSWORD STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET CRON_SECRET; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:${RUNTIME_SA}" --role=roles/secretmanager.secretAccessor --quiet >/dev/null
done

echo "Building and deploying (about 5-10 minutes)..."
gcloud run deploy "$SERVICE" --source . --region "$REGION" --allow-unauthenticated --service-account "$RUNTIME_SA" \
  --min-instances 0 --max-instances 2 --concurrency 40 --cpu 1 --memory 1Gi --timeout 300 \
  --set-env-vars STORE_MODE=production,NODE_ENV=production,CRON_BUDGET_MS=240000 \
  --set-secrets DATABASE_URL=DATABASE_URL:latest,SECRETS_KEY=SECRETS_KEY:latest,ADMIN_PASSWORD=ADMIN_PASSWORD:latest,STRIPE_SECRET_KEY=STRIPE_SECRET_KEY:latest,STRIPE_WEBHOOK_SECRET=STRIPE_WEBHOOK_SECRET:latest,CRON_SECRET=CRON_SECRET:latest \
  --quiet
URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')"
echo "Live at $URL"
# Stripe success and cancel links need the real address.
gcloud run services update "$SERVICE" --region "$REGION" --update-env-vars "SITE_URL=$URL" --quiet >/dev/null
curl -fsS "$URL/api/health" >/dev/null && echo "Health check OK" || echo "Health check FAILED: open $URL/api/health"

echo "Scheduling the background jobs every 5 minutes (Cloud Scheduler)..."
CRON="$(gcloud secrets versions access latest --secret=CRON_SECRET)"
if gcloud scheduler jobs describe smash-cron --location "$REGION" >/dev/null 2>&1; then
  gcloud scheduler jobs update http smash-cron --location "$REGION" --schedule="*/5 * * * *" --uri="$URL/api/cron?mode=due" --http-method=POST --update-headers="Authorization=Bearer $CRON" --attempt-deadline=300s --quiet >/dev/null
else
  gcloud scheduler jobs create http smash-cron --location "$REGION" --schedule="*/5 * * * *" --uri="$URL/api/cron?mode=due" --http-method=POST --headers="Authorization=Bearer $CRON" --attempt-deadline=300s --quiet >/dev/null
fi
unset CRON
echo "Scheduler job smash-cron set."

echo
echo "Stripe test webhook (once): https://dashboard.stripe.com/test/webhooks/create"
echo "  Endpoint URL: $URL/api/stripe/webhook"
echo "  Events: checkout.session.completed, checkout.session.expired, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed, charge.succeeded"
echo "  Then copy its signing secret (whsec_...) and run:"
echo "    read -rs W && printf '%s' \"\$W\" | gcloud secrets versions add STRIPE_WEBHOOK_SECRET --data-file=- && gcloud run services update $SERVICE --region $REGION --quiet"
echo
echo "Last step: set a budget alert so you get an email before anything costs money:"
echo "  https://console.cloud.google.com/billing/budgets  ->  Create budget  ->  \$5  ->  Finish"

#!/usr/bin/env bash
# Nightly logical copy of the database to S3 in Mumbai (NFR-08), on top of the managed
# database's own daily snapshots. Needs BACKUP_DATABASE_URL (a read-capable login),
# BACKUP_BUCKET and AWS credentials for an IAM user that may only put objects in that bucket.
set -euo pipefail
: "${BACKUP_DATABASE_URL:?}" "${BACKUP_BUCKET:?}"
stamp="$(date -u +%Y-%m-%dT%H%MZ)"
file="$(mktemp -d)/attloc-$stamp.dump"
pg_dump --format=custom --no-owner --no-privileges "$BACKUP_DATABASE_URL" --file "$file"
# The bucket keeps copies encrypted (SSE-KMS) and deletes them after 35 days (lifecycle rule).
aws s3 cp "$file" "s3://$BACKUP_BUCKET/db/attloc-$stamp.dump" \
  --region "${AWS_REGION:-ap-south-1}" --sse aws:kms --only-show-errors
rm -f "$file"
echo "backup ok: db/attloc-$stamp.dump"

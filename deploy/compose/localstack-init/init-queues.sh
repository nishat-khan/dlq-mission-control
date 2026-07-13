#!/bin/bash
# Runs inside LocalStack once SQS is ready. Creates the demo queue pair as FIFO
# queues with a REAL SQS redrive policy: after 3 failed receives a message moves
# to the DLQ via native SQS mechanics — nothing simulates dead-lettering.
#
# FIFO + MessageGroupId (tenant:MRN) gives per-patient ordering. Deduplication
# is EXPLICIT (producer supplies MessageDeduplicationId) — content-based dedup
# would silently swallow redriven messages, whose bodies are identical.
set -euo pipefail

awslocal sqs create-queue --queue-name hl7-ingest-dlq.fifo --attributes '{"FifoQueue":"true"}'

DLQ_ARN=$(awslocal sqs get-queue-attributes \
  --queue-url "$(awslocal sqs get-queue-url --queue-name hl7-ingest-dlq.fifo --query QueueUrl --output text)" \
  --attribute-names QueueArn --query 'Attributes.QueueArn' --output text)

awslocal sqs create-queue --queue-name hl7-ingest.fifo --attributes "{
  \"FifoQueue\": \"true\",
  \"VisibilityTimeout\": \"3\",
  \"RedrivePolicy\": \"{\\\"deadLetterTargetArn\\\":\\\"${DLQ_ARN}\\\",\\\"maxReceiveCount\\\":\\\"3\\\"}\"
}"

echo "queues ready: hl7-ingest.fifo -> hl7-ingest-dlq.fifo (maxReceiveCount=3)"

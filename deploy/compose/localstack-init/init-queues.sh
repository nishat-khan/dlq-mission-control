#!/bin/bash
# Runs inside LocalStack once SQS is ready. Creates the demo queue pair with a
# REAL SQS redrive policy: after 3 failed receives a message moves to the DLQ
# via native SQS mechanics — nothing in this project simulates dead-lettering.
set -euo pipefail

awslocal sqs create-queue --queue-name hl7-ingest-dlq

DLQ_ARN=$(awslocal sqs get-queue-attributes \
  --queue-url "$(awslocal sqs get-queue-url --queue-name hl7-ingest-dlq --query QueueUrl --output text)" \
  --attribute-names QueueArn --query 'Attributes.QueueArn' --output text)

awslocal sqs create-queue --queue-name hl7-ingest --attributes "{
  \"VisibilityTimeout\": \"3\",
  \"RedrivePolicy\": \"{\\\"deadLetterTargetArn\\\":\\\"${DLQ_ARN}\\\",\\\"maxReceiveCount\\\":\\\"3\\\"}\"
}"

echo "queues ready: hl7-ingest -> hl7-ingest-dlq (maxReceiveCount=3)"

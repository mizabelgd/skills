import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const s3 = new S3Client({});

export async function resize(event) {
  for (const record of event.Records || []) {
    await s3.send(new PutObjectCommand({ Bucket: process.env.ASSETS_BUCKET, Key: record.messageId, Body: '' }));
  }
  return { statusCode: 200 };
}

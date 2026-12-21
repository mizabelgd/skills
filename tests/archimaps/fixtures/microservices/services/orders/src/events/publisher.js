import { Kafka } from 'kafkajs';

const kafka = new Kafka({ clientId: 'orders', brokers: process.env.KAFKA_BROKERS.split(',') });
const producer = kafka.producer();

export async function publishOrderCreated(order) {
  await producer.connect();
  await producer.send({
    topic: 'order.created',
    messages: [{ key: String(order.id), value: JSON.stringify(order) }],
  });
}

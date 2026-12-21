import os

from aiokafka import AIOKafkaProducer

producer = AIOKafkaProducer(bootstrap_servers=os.environ["KAFKA_BOOTSTRAP"])


async def publish_payment_completed(result):
    await producer.send_and_wait("payment.completed", result)

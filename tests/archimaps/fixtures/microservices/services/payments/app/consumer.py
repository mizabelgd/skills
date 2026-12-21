import os

from aiokafka import AIOKafkaConsumer

from app.stripe_client import charge
from app.producer import publish_payment_completed


async def consume():
    consumer = AIOKafkaConsumer("order.created", bootstrap_servers=os.environ["KAFKA_BOOTSTRAP"])
    await consumer.start()
    async for msg in consumer:
        result = charge(msg.value)
        await publish_payment_completed(result)

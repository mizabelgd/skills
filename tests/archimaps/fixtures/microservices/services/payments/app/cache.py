import os

import redis

client = redis.from_url(os.environ["REDIS_URL"])


def get_payment_status(payment_id):
    return client.get(f"payment:{payment_id}")

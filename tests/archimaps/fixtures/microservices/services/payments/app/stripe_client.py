import os

import requests


def charge(order):
    # Charges the customer through Stripe's REST API.
    return requests.post(
        "https://api.stripe.com/v1/charges",
        auth=(os.environ["STRIPE_API_KEY"], ""),
        data={"amount": order["total_cents"], "currency": "usd"},
    ).json()

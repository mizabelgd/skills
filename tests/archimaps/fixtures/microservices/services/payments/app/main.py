from fastapi import FastAPI

from app.cache import get_payment_status

app = FastAPI()


@app.get("/api/payments/{payment_id}")
def read_payment(payment_id: str):
    return {"id": payment_id, "status": get_payment_status(payment_id)}

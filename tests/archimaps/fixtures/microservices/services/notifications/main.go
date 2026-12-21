package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"strings"

	"github.com/segmentio/kafka-go"
)

func main() {
	reader := kafka.NewReader(kafka.ReaderConfig{
		Brokers: strings.Split(os.Getenv("KAFKA_BROKERS"), ","),
		Topic:   "payment.completed",
		GroupID: "notifications",
	})
	for {
		msg, err := reader.ReadMessage(context.Background())
		if err != nil {
			log.Fatal(err)
		}
		resp, err := http.Get(os.Getenv("ORDERS_API") + "/api/orders/" + string(msg.Key))
		if err == nil {
			resp.Body.Close()
		}
		log.Printf("notify customer for order %s", msg.Key)
	}
}

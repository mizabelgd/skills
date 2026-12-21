FROM golang:1.22 AS build
WORKDIR /src
COPY . .
RUN go build -o /notifications .

FROM gcr.io/distroless/base
COPY --from=build /notifications /notifications
CMD ["/notifications"]

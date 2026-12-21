provider "aws" {
  region = "us-east-1"
}

resource "aws_eks_cluster" "main" {
  name     = "shop-cluster"
  role_arn = aws_iam_role.eks.arn
  vpc_config {
    subnet_ids = var.subnet_ids
  }
}

resource "aws_db_instance" "orders" {
  identifier     = "orders-db"
  engine         = "postgres"
  engine_version = "16.3"
  instance_class = "db.t4g.medium"
  username       = "orders"
  password       = var.db_password
}

resource "aws_sqs_queue" "image_jobs" {
  name = "image-jobs"
}

resource "aws_s3_bucket" "assets" {
  bucket = "acme-shop-assets"
}

resource "aws_lambda_function" "resize" {
  function_name = "resize-images"
  runtime       = "nodejs20.x"
  handler       = "handler.resize"
  role          = aws_iam_role.lambda.arn
}

resource "aws_iam_role" "eks" {
  name = "eks-role"
  assume_role_policy = "{}"
}

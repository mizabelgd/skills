// Technology catalog: maps package names to what they *mean* architecturally.
// Extend freely; every entry is a hint, and a dependency alone never proves
// runtime communication (the analyzer requires code or config evidence).
//
// category:
//   server   - HTTP/RPC server framework  -> unit is a service
//   ui       - UI framework                -> unit is a frontend
//   worker   - background job framework    -> unit is a job/worker
//   datastore- database / cache client     (tech = engine)
//   orm      - ORM (engine resolved elsewhere)
//   messaging- broker client               (tech = broker)
//   http     - outbound HTTP client
//   saas     - SDK for an external service (tech = service name)
//   cloud    - cloud SDK (tech = provider/service)

const C = (category, tech, extra = {}) => ({ category, tech, ...extra });

const NPM = {
  express: C('server', 'Express'), fastify: C('server', 'Fastify'), koa: C('server', 'Koa'), hapi: C('server', 'hapi'),
  '@hapi/hapi': C('server', 'hapi'), '@nestjs/core': C('server', 'NestJS'), hono: C('server', 'Hono'), restify: C('server', 'Restify'),
  'apollo-server': C('server', 'Apollo GraphQL'), '@apollo/server': C('server', 'Apollo GraphQL'), 'graphql-yoga': C('server', 'GraphQL Yoga'),
  '@grpc/grpc-js': C('server', 'gRPC'), 'socket.io': C('server', 'Socket.IO'), ws: C('server', 'WebSocket'), '@trpc/server': C('server', 'tRPC'),
  'aws-lambda': C('server', 'AWS Lambda'), '@remix-run/node': C('server', 'Remix'),
  next: C('ui', 'Next.js', { alsoServer: true }), nuxt: C('ui', 'Nuxt', { alsoServer: true }), react: C('ui', 'React'), 'react-dom': C('ui', 'React'),
  vue: C('ui', 'Vue'), '@angular/core': C('ui', 'Angular'), svelte: C('ui', 'Svelte'), '@sveltejs/kit': C('ui', 'SvelteKit', { alsoServer: true }),
  'solid-js': C('ui', 'Solid'), preact: C('ui', 'Preact'), 'react-native': C('ui', 'React Native'), expo: C('ui', 'Expo'), astro: C('ui', 'Astro'),
  electron: C('ui', 'Electron'),
  pg: C('datastore', 'PostgreSQL'), postgres: C('datastore', 'PostgreSQL'), '@neondatabase/serverless': C('datastore', 'PostgreSQL'),
  mysql: C('datastore', 'MySQL'), mysql2: C('datastore', 'MySQL'), mongodb: C('datastore', 'MongoDB'), mongoose: C('datastore', 'MongoDB'),
  redis: C('datastore', 'Redis', { kind: 'cache' }), ioredis: C('datastore', 'Redis', { kind: 'cache' }), '@upstash/redis': C('datastore', 'Redis', { kind: 'cache' }),
  sqlite3: C('datastore', 'SQLite'), 'better-sqlite3': C('datastore', 'SQLite'), mssql: C('datastore', 'SQL Server'), tedious: C('datastore', 'SQL Server'),
  'cassandra-driver': C('datastore', 'Cassandra'), '@elastic/elasticsearch': C('datastore', 'Elasticsearch'), 'neo4j-driver': C('datastore', 'Neo4j'),
  '@aws-sdk/client-dynamodb': C('datastore', 'DynamoDB'), '@aws-sdk/lib-dynamodb': C('datastore', 'DynamoDB'), 'firebase-admin': C('saas', 'Firebase'),
  '@supabase/supabase-js': C('saas', 'Supabase'), memcached: C('datastore', 'Memcached', { kind: 'cache' }),
  '@prisma/client': C('orm', 'Prisma'), prisma: C('orm', 'Prisma'), typeorm: C('orm', 'TypeORM'), sequelize: C('orm', 'Sequelize'), knex: C('orm', 'Knex'),
  'drizzle-orm': C('orm', 'Drizzle'), '@mikro-orm/core': C('orm', 'MikroORM'), objection: C('orm', 'Objection'),
  kafkajs: C('messaging', 'Kafka'), 'node-rdkafka': C('messaging', 'Kafka'), '@confluentinc/kafka-javascript': C('messaging', 'Kafka'),
  amqplib: C('messaging', 'RabbitMQ'), 'amqp-connection-manager': C('messaging', 'RabbitMQ'), '@aws-sdk/client-sqs': C('messaging', 'SQS'),
  '@aws-sdk/client-sns': C('messaging', 'SNS'), '@aws-sdk/client-eventbridge': C('messaging', 'EventBridge'), nats: C('messaging', 'NATS'),
  '@google-cloud/pubsub': C('messaging', 'Google Pub/Sub'), bullmq: C('messaging', 'BullMQ (Redis)'), bull: C('messaging', 'Bull (Redis)'),
  '@azure/service-bus': C('messaging', 'Azure Service Bus'), mqtt: C('messaging', 'MQTT'),
  axios: C('http', 'axios'), got: C('http', 'got'), 'node-fetch': C('http', 'node-fetch'), undici: C('http', 'undici'), ky: C('http', 'ky'),
  '@tanstack/react-query': C('http', 'React Query'), 'graphql-request': C('http', 'graphql-request'), '@apollo/client': C('http', 'Apollo Client'),
  stripe: C('saas', 'Stripe'), '@stripe/stripe-js': C('saas', 'Stripe'), twilio: C('saas', 'Twilio'), '@sendgrid/mail': C('saas', 'SendGrid'),
  openai: C('saas', 'OpenAI'), '@anthropic-ai/sdk': C('saas', 'Anthropic'), '@slack/web-api': C('saas', 'Slack'), '@sentry/node': C('saas', 'Sentry'),
  '@sentry/react': C('saas', 'Sentry'), '@sentry/nextjs': C('saas', 'Sentry'), 'posthog-js': C('saas', 'PostHog'), mailgun: C('saas', 'Mailgun'),
  'mailgun.js': C('saas', 'Mailgun'), nodemailer: C('saas', 'SMTP'), '@auth0/auth0-react': C('saas', 'Auth0'), auth0: C('saas', 'Auth0'),
  '@clerk/nextjs': C('saas', 'Clerk'), algoliasearch: C('saas', 'Algolia'), '@google-cloud/storage': C('cloud', 'Google Cloud Storage', { kind: 'storage' }),
  '@aws-sdk/client-s3': C('cloud', 'S3', { kind: 'storage' }), '@aws-sdk/client-lambda': C('cloud', 'Lambda', { kind: 'function' }),
  '@azure/storage-blob': C('cloud', 'Azure Blob Storage', { kind: 'storage' }), 'aws-sdk': C('cloud', 'AWS SDK'),
  'bee-queue': C('messaging', 'Bee-Queue (Redis)'), agenda: C('worker', 'Agenda'), 'node-cron': C('worker', 'node-cron'),
};

const PYPI = {
  fastapi: C('server', 'FastAPI'), flask: C('server', 'Flask'), django: C('server', 'Django'), djangorestframework: C('server', 'Django REST'),
  starlette: C('server', 'Starlette'), aiohttp: C('server', 'aiohttp'), tornado: C('server', 'Tornado'), sanic: C('server', 'Sanic'),
  grpcio: C('server', 'gRPC'), litestar: C('server', 'Litestar'), uvicorn: C('server', 'Uvicorn'), gunicorn: C('server', 'Gunicorn'),
  streamlit: C('ui', 'Streamlit'), gradio: C('ui', 'Gradio'),
  celery: C('worker', 'Celery'), rq: C('worker', 'RQ'), dramatiq: C('worker', 'Dramatiq'), apscheduler: C('worker', 'APScheduler'), locust: C('worker', 'Locust'),
  psycopg2: C('datastore', 'PostgreSQL'), 'psycopg2-binary': C('datastore', 'PostgreSQL'), psycopg: C('datastore', 'PostgreSQL'), asyncpg: C('datastore', 'PostgreSQL'),
  pymysql: C('datastore', 'MySQL'), mysqlclient: C('datastore', 'MySQL'), aiomysql: C('datastore', 'MySQL'), pymongo: C('datastore', 'MongoDB'),
  motor: C('datastore', 'MongoDB'), redis: C('datastore', 'Redis', { kind: 'cache' }), 'aioredis': C('datastore', 'Redis', { kind: 'cache' }),
  elasticsearch: C('datastore', 'Elasticsearch'), 'cassandra-driver': C('datastore', 'Cassandra'), neo4j: C('datastore', 'Neo4j'), pyodbc: C('datastore', 'SQL Server'),
  sqlalchemy: C('orm', 'SQLAlchemy'), sqlmodel: C('orm', 'SQLModel'), 'tortoise-orm': C('orm', 'Tortoise'), peewee: C('orm', 'Peewee'), alembic: C('orm', 'Alembic'),
  'kafka-python': C('messaging', 'Kafka'), aiokafka: C('messaging', 'Kafka'), 'confluent-kafka': C('messaging', 'Kafka'), pika: C('messaging', 'RabbitMQ'),
  'aio-pika': C('messaging', 'RabbitMQ'), kombu: C('messaging', 'RabbitMQ'), 'nats-py': C('messaging', 'NATS'), 'google-cloud-pubsub': C('messaging', 'Google Pub/Sub'),
  'azure-servicebus': C('messaging', 'Azure Service Bus'), 'paho-mqtt': C('messaging', 'MQTT'),
  requests: C('http', 'requests'), httpx: C('http', 'httpx'), urllib3: C('http', 'urllib3'),
  stripe: C('saas', 'Stripe'), twilio: C('saas', 'Twilio'), sendgrid: C('saas', 'SendGrid'), openai: C('saas', 'OpenAI'), anthropic: C('saas', 'Anthropic'),
  'sentry-sdk': C('saas', 'Sentry'), 'slack-sdk': C('saas', 'Slack'), boto3: C('cloud', 'AWS SDK'), 'google-cloud-storage': C('cloud', 'Google Cloud Storage', { kind: 'storage' }),
  'azure-storage-blob': C('cloud', 'Azure Blob Storage', { kind: 'storage' }), 'firebase-admin': C('saas', 'Firebase'), supabase: C('saas', 'Supabase'),
};

// Prefix-matched ecosystems (module paths / maven coordinates / nuget ids).
const GO = [
  ['github.com/gin-gonic/gin', C('server', 'Gin')], ['github.com/labstack/echo', C('server', 'Echo')], ['github.com/gofiber/fiber', C('server', 'Fiber')],
  ['github.com/go-chi/chi', C('server', 'chi')], ['github.com/gorilla/mux', C('server', 'gorilla/mux')], ['google.golang.org/grpc', C('server', 'gRPC')],
  ['github.com/lib/pq', C('datastore', 'PostgreSQL')], ['github.com/jackc/pgx', C('datastore', 'PostgreSQL')], ['github.com/go-sql-driver/mysql', C('datastore', 'MySQL')],
  ['go.mongodb.org/mongo-driver', C('datastore', 'MongoDB')], ['github.com/redis/go-redis', C('datastore', 'Redis', { kind: 'cache' })],
  ['github.com/go-redis/redis', C('datastore', 'Redis', { kind: 'cache' })], ['github.com/mattn/go-sqlite3', C('datastore', 'SQLite')],
  ['gorm.io/gorm', C('orm', 'GORM')], ['entgo.io/ent', C('orm', 'ent')], ['github.com/jmoiron/sqlx', C('orm', 'sqlx')],
  ['github.com/segmentio/kafka-go', C('messaging', 'Kafka')], ['github.com/IBM/sarama', C('messaging', 'Kafka')], ['github.com/Shopify/sarama', C('messaging', 'Kafka')],
  ['github.com/confluentinc/confluent-kafka-go', C('messaging', 'Kafka')], ['github.com/twmb/franz-go', C('messaging', 'Kafka')],
  ['github.com/rabbitmq/amqp091-go', C('messaging', 'RabbitMQ')], ['github.com/streadway/amqp', C('messaging', 'RabbitMQ')], ['github.com/nats-io/nats.go', C('messaging', 'NATS')],
  ['cloud.google.com/go/pubsub', C('messaging', 'Google Pub/Sub')], ['github.com/aws/aws-sdk-go', C('cloud', 'AWS SDK')], ['github.com/stripe/stripe-go', C('saas', 'Stripe')],
];

const MAVEN = [
  ['org.springframework.boot:spring-boot-starter-web', C('server', 'Spring Web')], ['org.springframework.boot:spring-boot-starter-webflux', C('server', 'Spring WebFlux')],
  ['io.quarkus:quarkus-resteasy', C('server', 'Quarkus')], ['io.micronaut', C('server', 'Micronaut')], ['io.ktor:ktor-server', C('server', 'Ktor')], ['io.grpc', C('server', 'gRPC')],
  ['org.postgresql:postgresql', C('datastore', 'PostgreSQL')], ['mysql:mysql-connector', C('datastore', 'MySQL')], ['com.mysql:mysql-connector', C('datastore', 'MySQL')],
  ['org.springframework.boot:spring-boot-starter-data-mongodb', C('datastore', 'MongoDB')], ['org.mongodb', C('datastore', 'MongoDB')],
  ['org.springframework.boot:spring-boot-starter-data-redis', C('datastore', 'Redis', { kind: 'cache' })], ['redis.clients:jedis', C('datastore', 'Redis', { kind: 'cache' })],
  ['com.microsoft.sqlserver', C('datastore', 'SQL Server')], ['com.h2database:h2', C('datastore', 'H2')], ['com.oracle', C('datastore', 'Oracle')],
  ['org.springframework.boot:spring-boot-starter-data-jpa', C('orm', 'JPA')], ['org.hibernate', C('orm', 'Hibernate')], ['org.mybatis', C('orm', 'MyBatis')],
  ['org.springframework.kafka:spring-kafka', C('messaging', 'Kafka')], ['org.apache.kafka', C('messaging', 'Kafka')],
  ['org.springframework.boot:spring-boot-starter-amqp', C('messaging', 'RabbitMQ')], ['com.rabbitmq', C('messaging', 'RabbitMQ')],
  ['software.amazon.awssdk:sqs', C('messaging', 'SQS')], ['software.amazon.awssdk:s3', C('cloud', 'S3', { kind: 'storage' })],
  ['org.springframework.cloud:spring-cloud-starter-openfeign', C('http', 'OpenFeign')], ['com.squareup.okhttp3', C('http', 'OkHttp')],
  ['com.stripe', C('saas', 'Stripe')],
];

const NUGET = [
  ['Microsoft.AspNetCore', C('server', 'ASP.NET Core')], ['Grpc.AspNetCore', C('server', 'gRPC')], ['Npgsql', C('datastore', 'PostgreSQL')],
  ['Microsoft.EntityFrameworkCore.SqlServer', C('datastore', 'SQL Server')], ['Microsoft.Data.SqlClient', C('datastore', 'SQL Server')],
  ['Pomelo.EntityFrameworkCore.MySql', C('datastore', 'MySQL')], ['MySql.Data', C('datastore', 'MySQL')], ['MongoDB.Driver', C('datastore', 'MongoDB')],
  ['StackExchange.Redis', C('datastore', 'Redis', { kind: 'cache' })], ['Microsoft.EntityFrameworkCore', C('orm', 'Entity Framework')], ['Dapper', C('orm', 'Dapper')],
  ['Confluent.Kafka', C('messaging', 'Kafka')], ['RabbitMQ.Client', C('messaging', 'RabbitMQ')], ['MassTransit', C('messaging', 'MassTransit')],
  ['AWSSDK.SQS', C('messaging', 'SQS')], ['Azure.Messaging.ServiceBus', C('messaging', 'Azure Service Bus')], ['AWSSDK.S3', C('cloud', 'S3', { kind: 'storage' })],
  ['Stripe.net', C('saas', 'Stripe')], ['Hangfire', C('worker', 'Hangfire')],
];

const OTHER = {
  // rubygems / composer / cargo (exact names)
  rails: C('server', 'Ruby on Rails'), sinatra: C('server', 'Sinatra'), pg_gem: C('datastore', 'PostgreSQL'), sidekiq: C('worker', 'Sidekiq'),
  'laravel/framework': C('server', 'Laravel'), 'symfony/framework-bundle': C('server', 'Symfony'), 'actix-web': C('server', 'Actix Web'),
  axum: C('server', 'Axum'), rocket: C('server', 'Rocket'), sqlx: C('orm', 'sqlx'), diesel: C('orm', 'Diesel'), rdkafka: C('messaging', 'Kafka'),
  lapin: C('messaging', 'RabbitMQ'), tokio_postgres: C('datastore', 'PostgreSQL'), 'tokio-postgres': C('datastore', 'PostgreSQL'),
};

export function lookup(ecosystem, name) {
  if (!name) return null;
  switch (ecosystem) {
    case 'npm':
      return NPM[name] || null;
    case 'pypi':
      return PYPI[name.toLowerCase().replace(/_/g, '-')] || PYPI[name.toLowerCase()] || null;
    case 'go':
      return (GO.find(([p]) => name === p || name.startsWith(p + '/') || name.startsWith(p)) || [])[1] || null;
    case 'maven':
      return (MAVEN.find(([p]) => name === p || name.startsWith(p)) || [])[1] || null;
    case 'nuget':
      return (NUGET.find(([p]) => name === p || name.startsWith(p + '.') || name === p) || [])[1] || null;
    default:
      return OTHER[name] || null;
  }
}

// Container images -> component kind/tech (used for compose, k8s, helm).
const IMAGES = [
  [/^(postgres|postgis\/postgis|bitnami\/postgresql|timescale\/timescaledb|supabase\/postgres)/, 'database', 'PostgreSQL'],
  [/^(mysql|mariadb|bitnami\/mysql|bitnami\/mariadb)/, 'database', 'MySQL'],
  [/^(mongo|bitnami\/mongodb)/, 'database', 'MongoDB'],
  [/^(redis|bitnami\/redis|valkey\/valkey|redis\/redis-stack)/, 'cache', 'Redis'],
  [/^(memcached)/, 'cache', 'Memcached'],
  [/^(mcr\.microsoft\.com\/mssql|mcr\.microsoft\.com\/azure-sql-edge)/, 'database', 'SQL Server'],
  [/^(cassandra|scylladb)/, 'database', 'Cassandra'],
  [/^(neo4j)/, 'database', 'Neo4j'],
  [/^(docker\.elastic\.co\/elasticsearch|elasticsearch|opensearchproject\/opensearch)/, 'database', 'Elasticsearch'],
  [/^(amazon\/dynamodb-local)/, 'database', 'DynamoDB'],
  [/^(confluentinc\/cp-kafka|bitnami\/kafka|apache\/kafka|wurstmeister\/kafka|redpandadata\/redpanda|vectorized\/redpanda)/, 'queue', 'Kafka'],
  [/^(confluentinc\/cp-zookeeper|zookeeper|bitnami\/zookeeper)/, 'container', 'ZooKeeper'],
  [/^(rabbitmq|bitnami\/rabbitmq)/, 'queue', 'RabbitMQ'],
  [/^(nats)/, 'queue', 'NATS'],
  [/^(localstack\/localstack)/, 'container', 'LocalStack'],
  [/^(softwaremill\/elasticmq|roribio16\/alpine-sqs)/, 'queue', 'SQS'],
  [/^(minio\/minio|bitnami\/minio)/, 'storage', 'MinIO (S3)'],
  [/^(nginx|bitnami\/nginx)/, 'gateway', 'NGINX'],
  [/^(traefik)/, 'gateway', 'Traefik'],
  [/^(envoyproxy\/envoy)/, 'gateway', 'Envoy'],
  [/^(kong)/, 'gateway', 'Kong'],
  [/^(haproxy)/, 'gateway', 'HAProxy'],
  [/^(caddy)/, 'gateway', 'Caddy'],
  [/^(mailhog\/mailhog|axllent\/mailpit)/, 'external-api', 'SMTP (dev mail)'],
  [/^(prom\/prometheus)/, 'container', 'Prometheus'],
  [/^(grafana\/grafana)/, 'container', 'Grafana'],
  [/^(jaegertracing)/, 'container', 'Jaeger'],
];

export function classifyImage(image) {
  if (!image) return null;
  const img = String(image).toLowerCase().replace(/^docker\.io\//, '').replace(/^library\//, '');
  for (const [re, kind, tech] of IMAGES) if (re.test(img)) return { kind, tech };
  return null;
}

// URL scheme -> engine, used to resolve connection strings in config.
export const SCHEME_TECH = {
  postgres: 'PostgreSQL', postgresql: 'PostgreSQL', 'postgresql+asyncpg': 'PostgreSQL', 'postgresql+psycopg2': 'PostgreSQL', 'postgresql+psycopg': 'PostgreSQL',
  mysql: 'MySQL', 'mysql+pymysql': 'MySQL', mariadb: 'MySQL', mongodb: 'MongoDB', 'mongodb+srv': 'MongoDB', redis: 'Redis', rediss: 'Redis',
  amqp: 'RabbitMQ', amqps: 'RabbitMQ', kafka: 'Kafka', nats: 'NATS', sqlserver: 'SQL Server', mssql: 'SQL Server', http: 'HTTP', https: 'HTTP',
  grpc: 'gRPC',
};

/** Engines that are reachable over the network as messaging brokers. */
export const BROKER_TECHS = new Set(['Kafka', 'RabbitMQ', 'NATS', 'SQS', 'SNS', 'EventBridge', 'Google Pub/Sub', 'Azure Service Bus', 'MQTT']);

/** Normalise messaging techs that run on another engine (BullMQ -> Redis). */
export function brokerEngine(tech) {
  if (/\(Redis\)/.test(tech)) return 'Redis';
  if (tech === 'MassTransit') return 'RabbitMQ';
  return tech;
}

// Terraform / CloudFormation-ish resource types -> component kind/tech.
const TF = [
  [/^aws_(db_instance|rds_cluster)$/, 'database', 'AWS RDS'], [/^aws_dynamodb_table$/, 'database', 'DynamoDB'],
  [/^aws_elasticache_(cluster|replication_group)$/, 'cache', 'ElastiCache'], [/^aws_sqs_queue$/, 'queue', 'SQS'],
  [/^aws_sns_topic$/, 'topic', 'SNS'], [/^aws_msk_cluster$/, 'queue', 'Kafka (MSK)'], [/^aws_mq_broker$/, 'queue', 'Amazon MQ'],
  [/^aws_cloudwatch_event_bus$/, 'queue', 'EventBridge'], [/^aws_kinesis_stream$/, 'queue', 'Kinesis'],
  [/^aws_s3_bucket$/, 'storage', 'S3'], [/^aws_lambda_function$/, 'function', 'AWS Lambda'],
  [/^aws_(ecs_service)$/, 'container', 'ECS Service'], [/^aws_ecs_cluster$/, 'cluster', 'ECS'], [/^aws_eks_cluster$/, 'cluster', 'EKS'],
  [/^aws_(instance|launch_template|autoscaling_group)$/, 'container', 'EC2'], [/^aws_(lb|alb|elb)$/, 'gateway', 'Load Balancer'],
  [/^aws_(api_gateway_rest_api|apigatewayv2_api)$/, 'gateway', 'API Gateway'], [/^aws_cloudfront_distribution$/, 'gateway', 'CloudFront'],
  [/^aws_cognito_user_pool$/, 'external-api', 'Cognito'], [/^aws_ecr_repository$/, 'storage', 'ECR'], [/^aws_sfn_state_machine$/, 'job', 'Step Functions'],
  [/^aws_opensearch_domain|aws_elasticsearch_domain$/, 'database', 'OpenSearch'], [/^aws_vpc$/, 'environment', 'VPC'],
  [/^google_sql_database_instance$/, 'database', 'Cloud SQL'], [/^google_storage_bucket$/, 'storage', 'GCS'], [/^google_pubsub_topic$/, 'topic', 'Pub/Sub'],
  [/^google_pubsub_subscription$/, 'queue', 'Pub/Sub subscription'], [/^google_cloud_run(_v2)?_service$/, 'container', 'Cloud Run'],
  [/^google_cloudfunctions2?_function$/, 'function', 'Cloud Functions'], [/^google_container_cluster$/, 'cluster', 'GKE'],
  [/^google_redis_instance$/, 'cache', 'Memorystore'], [/^google_compute_instance$/, 'container', 'Compute Engine'],
  [/^azurerm_(postgresql|mysql|mssql)_.*server$/, 'database', 'Azure Database'], [/^azurerm_cosmosdb_account$/, 'database', 'Cosmos DB'],
  [/^azurerm_storage_account$/, 'storage', 'Azure Storage'], [/^azurerm_servicebus_(namespace|queue)$/, 'queue', 'Service Bus'],
  [/^azurerm_servicebus_topic$/, 'topic', 'Service Bus topic'], [/^azurerm_kubernetes_cluster$/, 'cluster', 'AKS'],
  [/^azurerm_(linux|windows)_function_app$/, 'function', 'Azure Functions'], [/^azurerm_(linux|windows)_web_app|azurerm_container_app$/, 'container', 'Azure App Service'],
  [/^azurerm_redis_cache$/, 'cache', 'Azure Cache for Redis'],
  [/^kubernetes_deployment(_v1)?$/, 'container', 'Kubernetes Deployment'], [/^helm_release$/, 'container', 'Helm release'],
];

export function classifyTerraform(type) {
  for (const [re, kind, tech] of TF) if (re.test(type)) return { kind, tech };
  return null;
}

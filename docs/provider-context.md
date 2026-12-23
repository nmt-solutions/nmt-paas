# NMT Deploy provider onboarding

## Product description

NMT Solutions is building its own self-service platform as a service (PaaS)
called NMT Deploy. Customers will deploy their own frontend and backend
applications, run background jobs and manage PostgreSQL databases on
infrastructure operated by NMT Solutions. We manage access, isolate customer
workloads, meter usage and bill customers directly.

## Intended use

Include the product description with the relevant paragraph below when an
integration or onboarding form asks about our business or use of the service.

### WorkOS

We plan to use WorkOS for sign-in and multi-factor authentication in the
NMT Deploy console. NMT Solutions controls which projects and services each
customer can access.

### GitHub

Customers will install the NMT Deploy GitHub App and choose which repositories
it can read. We will use that access to build and deploy their chosen commits.
We also plan to store private deployment images in GitHub Container Registry.

### Cloudflare R2

We plan to store private customer build artifacts and encrypted PostgreSQL
backups in separate R2 buckets. NMT Deploy will check access before retrieving
an object for a customer.

### Resend

We plan to send transactional email to NMT Deploy customers about their
accounts and services. NMT Solutions controls the sender and message content.
Customers will have no access to our Resend account or sending keys.

### Razorpay

NMT Solutions plans to charge customers in India in INR for NMT Deploy.
We intend to use subscriptions for monthly plans and one-time payments for
plan upgrades and additional compute. NMT Solutions will manage usage,
billing periods and access to paid features.

## Verification

Use only the NMT Deploy application or merchant profile. Keep customer data,
credentials and internal infrastructure details out of these descriptions.
Record submission and approval separately in the relevant integration ticket
with the date and a non-sensitive confirmation reference.

Local tests can check the application identity that the WorkOS and GitHub
SDKs send to simulated provider endpoints. They cannot establish submission,
provider approval or production readiness.

# Amazon RDS trust store

`aws-rds-global-bundle.pem` is the public Amazon RDS certificate authority bundle for all commercial regions, downloaded on 2026-11-28 from `https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem`, the address given in the [RDS documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html). It contains only public certificates. It is not a private key or account credential.

SHA-256 of the file: `90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`.

The deployed PostgreSQL connection uses `sslmode=verify-full` and `sslrootcert=server/certs/aws-rds-global-bundle.pem`. The build copies the bundle into the API and admin function packages. Keep hostname and certificate verification enabled. Refresh this file when AWS adds a regional authority or before the authorities it contains expire.

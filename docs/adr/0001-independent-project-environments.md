# Treat production and previews as independent project environments

A project has one production environment and may have multiple preview
environments; staging is another name for a preview. Services are
project-level definitions with independent instances, secrets, and data
in each environment, and additional environment instances do not consume
additional service slots. This preserves project-level singleton limits
while allowing previews to coexist without sharing production state.

The first release exposes production only. Multiple preview environments
remain a future capability with these isolation boundaries.

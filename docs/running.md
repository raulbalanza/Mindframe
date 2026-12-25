# Run Mindframe

[Back to the overview](../README.md)

The [README](../README.md#run-it) has the first steps. Every setting is explained in [.env.example](../.env.example).

## Reverse proxy

Behind a reverse proxy, set `TRUST_PROXY=true` and let WebSocket connections through (path `/live`). With Caddy this is all it takes:

```
notes.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

## Files

`docker compose` starts Garage next to Mindframe and creates its bucket and key from `S3_ACCESS_KEY` and `S3_SECRET_KEY` in `.env`. The keys must keep that form: `GK` and 24 hexadecimal digits, and 64 hexadecimal digits. Garage is not reachable from outside. People get files through Mindframe, which checks that they may see the page.

Files can be up to 50 MB; change that with `MAX_UPLOAD_MB`. If you have a Garage already, or another storage that speaks S3, put its address, bucket and region into the `app` service in `docker-compose.yml` and remove the `garage` service.

## Backups

Save the Postgres database (`docker compose exec postgres pg_dump -U mindframe mindframe`) and the `garage` volume.

## Updates

Get the new version and run `docker compose up -d --build` again. Database migrations run by themselves when a new version starts.

## One instance only

Run one instance of the app. Live editing keeps open documents in memory, so two instances side by side would not see each other's changes.

## Version

The bottom of **Workspace settings, General** shows the commit that Mindframe was built from, such as *version 55b02d3*. Build from a git checkout, or it says *unknown version*.

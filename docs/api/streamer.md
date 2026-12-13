# Streamer words

Streamer mode swaps real names on the dashboard for neutral labels (Project A, Owner, folder-1), so you can share your screen or take a screenshot without showing your projects, folders or name. The page does the swapping with `dashboard/lib/streamer.js`; this route tells it which words to swap. Served by `tools/lib/api/streamer.mjs`.

## GET /api/v2/streamer/words

The words are built at run time from your config, never read from a file of words:

- `groups.project`: one entry per project in config order, its id, its name and its folder's last name, which share one label;
- `projects`: the same words as one flat list;
- `paths`: each project's folder, the projects root, the state folder and your home folder;
- `owner`: your user folder's name (when your home folder sits in a Users or home folder) and your display name.

Left out on purpose: the default display name `you`, any word under 4 characters, and relative or root-only folders, so ordinary page text never turns into labels.

- **Request:** no body.
- **Answer:** 200 `{ "words": { "projects", "paths", "owner", "groups": { "project" } } }`. Read only: the route writes nothing and logs no word.
- **Errors:** 403 `Streamer words are for the page on this machine only` for any client that is not on this machine, with or without the LAN token. 405 for any method but GET. 404 for any other path under `/api/v2/streamer/`. 500 when the words cannot be built. 401 without the token.
- **Access:** a read, plus this machine only. See [access.md](access.md).

With a made-up config of one project and the display name Sample User:

```json
{
  "words": {
    "projects": ["project-a", "Project A"],
    "paths": ["/srv/work/project-a", "/srv/work", "/srv/work/partwise/.partwise", "/srv/sample-home"],
    "owner": ["Sample User"],
    "groups": { "project": [["project-a", "Project A"]] }
  }
}
```

That list is the very stuff streamer mode exists to hide, which is why it never leaves this machine.

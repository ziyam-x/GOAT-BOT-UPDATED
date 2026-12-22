# Avatar effect GIFs

Place these four animated GIFs in this folder, with exactly these names:

| File | Effect | ID |
|------|--------|----|
| `avatar_love.gif` | `AVATAR_LOVE` | 1000 |
| `avatar_angry.gif` | `AVATAR_ANGER` / `AVATAR_ANGRY` | 1001 |
| `avatar_laugh.gif` | `AVATAR_LAUGH` | 1002 |
| `avatar_cry.gif` | `AVATAR_CRY` | 1003 |

They are not shipped: the reference archive did not contain them.
When you send an avatar effect without your own attachment, the matching GIF is
uploaded on that send. Upload IDs are never cached. If a file is missing, a
warning is logged and the message goes out without a GIF.

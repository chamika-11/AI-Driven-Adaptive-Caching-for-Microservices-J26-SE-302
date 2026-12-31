# Download more real trace parts (SNIA IOTTA) - exact steps

Goal: (A) a longer window for cluster 52 (parts 001 and 002 -> about 6.7 hours in total with the part you already have) and (B) a second cluster
(cluster 22, part 000, about 10 hours in one file) for a cross-trace test. Each file is about 1.2-1.3 GB. `E:` has about 90 GB free.

## Files, in priority order
| # | File to download | Size | Why |
|---|---|---|---|
| 1 | Cluster 52, Part 001 | about 1.2 GB | continues the part you already have (must be consecutive) |
| 2 | Cluster 52, Part 002 | about 1.2 GB | brings the window to about 6.7 h (the design asked for >= 6 h) |
| 3 | Cluster 22, Part 000 | 1.28 GB | second real cluster, about 10 h of traffic, TTL-related |
| optional | Cluster 12, Part 000 | about 1.2-2.5 GB | write-heavy third cluster; only after 1-3 worked |

## Steps (same clicks you used before)
1. Open `https://iotta.snia.org/traces/key-value` (Chrome, cookies ON, logged in if SNIA asks).
2. Memcached row -> **Choose an action...** -> **View subtraces** -> you get the list of clusters with sizes (12 = 78.1 GB, 22 = 30.3 GB, 52 = 111 GB).
3. On the **Cluster 52** row open the action menu and choose the "view" option (the one that lists the parts). In the parts table set **Show 100 per page** (top right) if Part 001/002 are not visible.
4. On the row **Part 001**: **Choose an action...** -> **Download via HTTPS**. Accept the licence if asked. Repeat for **Part 002**.
5. Go back to the cluster list, open **Cluster 22** the same way, and download **Part 000** (action -> Download via HTTPS).
6. Do NOT choose "Download via Unix shell script" or "Windows batch script", and do NOT download all parts.
7. Wait for every download to finish (no `.crdownload` ending). Expected names: `cluster52.001.zst`, `cluster52.002.zst`, `cluster22.000.zst`. Do not rename or unzip.
8. Leave them in Downloads or move them to `E:\Research\reinforcement_learning_research\data\raw\twitter_full\`. Tell me the file names and sizes.

## If something fails
* Download stops: Chrome keeps a `.crdownload`; tell me its name and size (a partial file is still usable).
* The menu shows different words: send a screenshot of the menu.
* Slow: one file at a time is fine; they are independent.

## What I do after that (not before you send the names)
1. Check the files, profile them, and confirm the timestamps of part 001 continue part 000.
2. Write Addendum R2 BEFORE any run: window = parts 000-002 of cluster 52, the 1% key sample, capacities, seeds, and the cross-trace test
   (train on cluster 52, test on cluster 22, and the reverse), with criteria fixed in advance.
3. Run baselines and agents (about 1-2 hours of low-priority compute) and report.

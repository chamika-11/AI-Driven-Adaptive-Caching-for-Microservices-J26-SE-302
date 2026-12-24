# Finish the S3-FIFO experiment (Addendum M11-F) on Kaggle - step by step

**Why Kaggle:** your PC runs hot. 15 of the 30 trainings are already done and saved (in the zip). Kaggle only does the other ~15 trainings
plus the reference policies: about **1 hour of Kaggle time** (4 CPU cores), plus ~10-15 minutes of setup. Your PC does nothing meanwhile.
It does not make the job faster than your PC (4 cores vs 5 workers); it saves your PC's heat and power.

## Files you need (in `E:\Research\reinforcement_learning_research\kaggle_bundle\`)
* `rlcache_kaggle.zip` - the project + the 15 finished trainings (0.4 MB)
* `M11F_s3_kaggle.ipynb` - the notebook

## One-time setup
1. Go to **kaggle.com** and sign in. **Verify your phone number** (Account > Settings > Phone verification): without it Kaggle will not let you
   switch Internet on, and the notebook needs Internet for a one-time `pip install`.
2. **Create the dataset:** left menu **Datasets** > **+ New Dataset** > drag `rlcache_kaggle.zip` in > title it e.g. `rlcache-kaggle` > **Create**.
   (Keep it private. Kaggle may unpack the zip automatically; the notebook handles both cases.)

## Run it
3. Left menu **Code** > **+ New Notebook**. Menu **File > Import Notebook** (or the upload icon) and choose `M11F_s3_kaggle.ipynb`.
   (If the import is not offered, create an empty notebook and copy the cells from the file.)
4. Right panel **Input > + Add Input** > search your dataset `rlcache-kaggle` > add it.
5. Top menu **Settings**:
   * **Accelerator: None** (CPU). Do NOT pick GPU or TPU: they give no speed-up here and use your weekly quota.
   * **Internet: On** (the menu item says "Turn off internet" when it is already on).
   * Persistence can stay "No persistence".
6. Run the cells **one at a time** with Shift+Enter, and read the *"You should see"* note under each:
   * Step 1 shows ~4 cores and your dataset. Step 2 unpacks it. Step 3 installs packages. Step 4 is a quick self-check (`... passed`).
   * **Step 5 is the long one (about 1 hour).** Lines like `train seed 125 dqn:main@s3fifo: +1 rows` mean progress.
   * Step 6 prints the result and the verdict line `PRE-REGISTERED VERDICT (Amendment M11-F): ...`. Copy the whole output to me.
7. **Better for a long run:** instead of Shift+Enter, click **Save Version** (top right) > **Save & Run All (Commit)** > Save. Kaggle then runs the
   whole notebook in the background; you can close the tab and the PC. When it finishes, open the notebook's **Output** tab, download
   `dqn_s3_dev.csv` and `dqn_s3_dev_report.json`, and put them in `E:\Research\reinforcement_learning_research\results\`. Tell me and I will record the verdict.

## If something goes wrong
| What you see | What to do |
|---|---|
| Cannot turn Internet on | Verify your phone number (step 1) |
| `IndexError` in Step 2 | The dataset is not added: do step 4 |
| `failed` in Step 4 | Stop and send me the output |
| Session stops during Step 5 | Run Steps 2, 3, 5 again. Finished trainings are not repeated |
| Notebook says it is using GPU | Settings > Accelerator > None, then restart the session |

## Rules for this experiment
* Do not change numbers in the Step 5 command (seeds 120-129, arms). The experiment was written down in advance.
* It never touches the evaluation seeds 0-9.

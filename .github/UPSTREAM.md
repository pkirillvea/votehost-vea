# Upstream tracking

This repository is VEA's fork of [Cableboy1515/VoteHost](https://github.com/Cableboy1515/VoteHost). The `main` branch tracks upstream exactly and never carries local commits. All VEA-specific changes live on `vea/main`, which is what we deploy: the production host runs the `vea/main` branch. To pull in upstream changes, run `git checkout main && git pull upstream main && git push origin main && git checkout vea/main && git merge main && git push`, then resolve any merge conflicts on `vea/main` before deploying.

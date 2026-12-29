# Packages for home servers

Open-OverLeaf is one Docker image, so any system that runs containers can run it. These files are for the ones with an app store. The image has TeX Live inside and is about 3 GB.

| System            | Files                                                  | What it does                                                                 |
| ----------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Unraid            | [unraid/open-overleaf.xml](unraid/open-overleaf.xml)   | Runs as Unraid's own user (99:100), with its data in `appdata`               |
| Umbrel            | [umbrel](umbrel)                                       | Runs as user 1000 behind the Umbrel login, with its data in the app's folder |
| CasaOS and ZimaOS | [casaos/docker-compose.yml](casaos/docker-compose.yml) | Keeps its data in `/DATA/AppData/open-overleaf`                              |

On all three, open the page right after you install it. The first account becomes the admin.

## Umbrel

In the Umbrel App Store, open the menu in the top right, choose **Community App Stores** and add `https://github.com/Hariprashad-Ravikumar/open-overleaf-apps`. Then open the new store and install Open-OverLeaf.

## Install without a store

- **CasaOS and ZimaOS:** choose to install a custom app, import `casaos/docker-compose.yml` and install it.
- **Unraid:** save `unraid/open-overleaf.xml` in `/boot/config/plugins/dockerMan/templates-user`, then pick it under Docker, Add Container, Template.

## How they are checked

The [Store packages](../.github/workflows/packages.yml) workflow starts the published image on Intel and ARM with the user, folders and ports that each store uses. It makes the first account, compiles with pdfLaTeX and LuaLaTeX, opens a live connection, clones a project with git and pushes to it, restarts, and checks that everything is still there. It doesn't run Unraid, umbrelOS or CasaOS themselves.

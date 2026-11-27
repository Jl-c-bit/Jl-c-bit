# Engagement Scope — Meta Bug Bounty

> Program: **Meta Bug Bounty** — https://bugbounty.meta.com/
> Meta runs its OWN program (NOT HackerOne / Bugcrowd), so `cbh scope import`
> cannot fetch it automatically. The list below is a STARTER derived from Meta's
> long-standing public scope. **VERIFY every line against the live program policy
> before any active testing** — scope and bounty terms change.
>
> Gate every asset first:
>   python3 Claude-BugHunter/engine/scope.py <asset> --md Targets/meta/scope.md

## In scope
- facebook.com — verify on program page
- instagram.com — verify on program page
- whatsapp.com — verify on program page
- meta.com — verify on program page
- oculus.com — verify on program page
- messenger.com — verify on program page
- fb.com — verify on program page
- workplace.com — verify on program page

## Out of scope
- developers.facebook.com — platform/third-party conditions; confirm wording

## Needs manual review
<!-- Confirm on the program page, then move the line up into '## In scope' as a bullet -->
<!-- - *.fbcdn.net          CDN, often informational-only -->
<!-- - *.cdninstagram.com    CDN -->
<!-- Program also excludes: social engineering, DoS/DDoS, spam/brute-force, -->
<!-- physical attacks, third-party apps not operated by Meta, and acquired -->
<!-- companies still on their own infra. Confirm current policy wording. -->

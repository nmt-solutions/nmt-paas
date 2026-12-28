import json
import pathlib
import subprocess

ROOT = pathlib.Path("/var/lib/nmt-poc/20261116-actual-host")
assert (ROOT / "OWNED_BY_NMT_POC").is_file()
rules = ROOT / "maas-lab/firewall.nft"
rules.write_text("""
table inet nmt_maas_lab_20261116 {
    chain input {
        type filter hook input priority -210; policy accept;
        iifname "nmaasbr0" ct state established,related accept
        iifname "nmaasbr0" ip saddr 172.31.244.2 tcp dport 19090 counter accept
        iifname "nmaasbr0" counter drop
    }
    chain forward {
        type filter hook forward priority -210; policy accept;
        iifname "nmaasbr0" counter drop
        oifname "nmaasbr0" counter drop
    }
}
""")
subprocess.run(["nft", "-f", str(rules)], check=True, capture_output=True)
print(
    json.dumps(
        {
            "guardInstalled": True,
            "physicalHostBmcPortAllowedOnlyFrom": "172.31.244.2",
            "allOtherLabToHostIngressDenied": True,
        }
    )
)

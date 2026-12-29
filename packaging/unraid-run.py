"""Prints the docker command that Unraid makes from the template, with the data folder given as the only argument."""
import shlex, sys
import xml.etree.ElementTree as ET

t = ET.parse('packaging/unraid/open-overleaf.xml').getroot()
get = lambda name: t.findtext(name, '').strip()
cmd = ['docker', 'run', '-d', f"--name={get('Name')}", f"--net={get('Network')}"]
for c in t.findall('Config'):
    value = c.text or c.get('Default')
    kind = c.get('Type')
    if kind == 'Port':
        cmd += ['-p', f"{value}:{c.get('Target')}/{c.get('Mode')}"]
    elif kind == 'Path':
        cmd += ['-v', f"{sys.argv[1]}:{c.get('Target')}:{c.get('Mode')}"]
    elif kind == 'Variable':
        cmd += ['-e', f"{c.get('Target')}={value}"]
print(shlex.join(cmd + shlex.split(get('ExtraParams')) + [get('Repository')]))

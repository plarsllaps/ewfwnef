{ pkgs ? import <nixpkgs> {} }:

let
  lib = pkgs.lib;
  linuxLibPath = lib.makeLibraryPath [
    pkgs.stdenv.cc.cc.lib
    pkgs.zlib
  ];
in
pkgs.mkShell {
  packages = with pkgs; [
    nodejs_22
    python3
    pkg-config
    curl
  ];

  shellHook = ''
    ${lib.optionalString pkgs.stdenv.isLinux ''
      export LD_LIBRARY_PATH="${linuxLibPath}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    ''}
    echo "Daybreak Tech Nix shell ready (node $(node --version)). Run: npm install && npm run dev"
  '';
}

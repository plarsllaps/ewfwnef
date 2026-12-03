{ pkgs ? import <nixpkgs> {} }:

let
  lib = pkgs.lib;
  nodePkg = pkgs.nodejs_24 or pkgs.nodejs_22;
  linuxLibPath = lib.makeLibraryPath [
    pkgs.stdenv.cc.cc.lib
    pkgs.zlib
  ];
in
pkgs.mkShell {
  packages = with pkgs; [
    nodePkg
    python3
    pkg-config
    curl
  ];

  shellHook = ''
    ${lib.optionalString pkgs.stdenv.isLinux ''
      export LD_LIBRARY_PATH="${linuxLibPath}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    ''}
    export ONNXRUNTIME_NODE_INSTALL_CUDA="''${ONNXRUNTIME_NODE_INSTALL_CUDA:-skip}"
    echo "Daybreak Tech Nix shell ready (node $(node --version)). Run: npm install && npm run dev"
  '';
}

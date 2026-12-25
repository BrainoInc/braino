#!/usr/bin/env bash
# A benchmark uses a loopback registry. The main release uses GHCR after verification.
set -euo pipefail
registry=${1:?registry required}
version=${TAG#v}
tls=true
if [[ $registry == localhost:5000 ]]; then tls=false; fi

: > images/digests
for name in braino braino-codelinker braino-plugin-host; do
  image="$registry/$name"
  sources=()
  for arch in amd64 arm64; do
    archive="oci-archive:images/$name-$arch.tar"
    # Keep the complete BuildKit index. A single-platform copy would discard
    # the provenance and SBOM that accompany the runnable manifest.
    digest=$(skopeo inspect --raw "$archive" | sha256sum | cut -d' ' -f1)
    ref="$image@sha256:$digest"
    skopeo copy --all --preserve-digests --dest-tls-verify="$tls" "$archive" "docker://$ref"
    sources+=("$ref")
  done

  docker buildx imagetools create --metadata-file images/index.json \
    -t "$image:$TAG" -t "$image:$version" -t "$image:${version%.*}" -t "$image:latest" \
    "${sources[@]}"
  digest=$(jq -er '."containerimage.descriptor".digest' images/index.json)
  ref="$image@$digest"
  # Verify the exact digest we will sign, independent of any mutable tags.
  skopeo inspect --raw --tls-verify="$tls" "docker://$ref" | jq -e '
    [.manifests[] | select(.platform.os == "linux")] as $images |
    [.manifests[] | select(.annotations["vnd.docker.reference.type"] == "attestation-manifest")
      | .annotations["vnd.docker.reference.digest"]] as $attestations |
    ([$images[].platform.architecture] | sort) == ["amd64","arm64"] and
    ([$images[].digest] | sort) == ($attestations | sort)'
  echo "$ref" | tee -a images/digests
done

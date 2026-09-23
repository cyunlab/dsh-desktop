# Expose a compatible contract from the bundled Desktop provider

Desktop ships its capability provider as a private Client plugin and exposes a stable v1 domain contract to independently released third-party Client plugins, without requiring an npm-distributed runtime package. Consumers isolate absent or incompatible capabilities so an unavailable Desktop feature cannot prevent the Web Client from starting, while compatible additions preserve existing method and result semantics. Development-time type declarations describe this contract; their distribution does not replace the bundled provider or prove that a user's Desktop supports a given capability.

The app icon capability in this v1 contract exposes only `setImage(image)` and `reset()`. Desktop restores saved icons internally at startup and after application replacement. The separate app update capability retains `observe()` and `open()`.

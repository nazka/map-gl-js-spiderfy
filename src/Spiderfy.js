import defaultOptions from './constants/default-options.js';
import { findAsync, getClusterLeavesAsync } from './utils/helpers.js';

class Spiderfy {
  constructor(map, options) {
    this.map = map;
    this.activeSpiderfyLayerIds = [];
    this.spiderifiedCluster = null;
    this.clickedParentClusterStyle = null;
    this.lastHoveredLeaf = null;
    this.options = {
      ...defaultOptions,
      ...(options || {}),
      circleOptions: {
        ...defaultOptions.circleOptions,
        ...(options?.circleOptions || {}),
      },
      spiralOptions: {
        ...defaultOptions.spiralOptions,
        ...(options?.spiralOptions || {}),
      },
    };
    this.mapevents = {};
    this.spiderfyRequestId = 0;
  }

  applyTo(layerId) {
    const layer = this.map.getLayer(layerId);
    if (layer.type !== 'symbol') {
      console.error(`map-gl-js-spiderfy found '${layer.type}' as layer type but only 'symbol' is supported`);
      return;
    }
    const source = this.map.getSource(layer.source);

    // re-applying to the same layer replaces its handlers instead of stacking a second set
    this._removeMapEvents(layerId);
    const mapevents = this.mapevents[layerId] = {};

    this.map.once('idle', mapevents.idle = () => {
      const layout = layer.layout?._values ? {} : (layer.layout || {});
      const paint = layer.paint?._values ? {} : (layer.paint || {});

      if (layer.layout?._values) {
        Object.keys(layer.layout._values).forEach((key) => {
          layout[key] = layer.layout._values[key]?.value?.value || layer.layout._values[key];
        });
      }

      if (layer.paint?._values) {
        Object.keys(layer.paint._values).forEach((key) => {
          paint[key] = layer.paint._values[key]?.value?.value || layer.paint._values[key];
        });
      }

      this.map.on('click', mapevents.click = (e) => {
        const { closeOnLeafClick, forceSpiderifyMinZoom } = this.options;
        const features = this.map.queryRenderedFeatures(e.point);

        const leaf = features.find(f => f.layer.id.includes(`${layerId}-spiderfy-leaf`));
        if (leaf) {
          const feature = this.spiderifiedCluster?.leaves[leaf.layer.id.split('-spiderfy-leaf')[1]];
          if (this.options.onLeafClick) this.options.onLeafClick(feature, e);
          if (closeOnLeafClick) this._clearSpiderifiedCluster();
          return;
        } else {
          this._clearSpiderifiedCluster();
        }

        const cluster = features.find(f => f.layer.id === layerId && f.properties?.cluster);

        if (cluster) {
          const prevClusterId = this.spiderifiedCluster?.cluster?.properties?.cluster_id;
          if (this.spiderifiedCluster && prevClusterId === cluster?.properties?.cluster_id) return;

          this.clickedParentClusterStyle = { type: layer.type, layout, paint };

          if (!forceSpiderifyMinZoom || forceSpiderifyMinZoom > this.map.getZoom()) {
            const requestId = this.spiderfyRequestId;
            source.getClusterExpansionZoom(cluster.properties.cluster_id).then((zoom) => {
              if (requestId !== this.spiderfyRequestId) return;
              if (zoom > forceSpiderifyMinZoom || zoom > this.map.getMaxZoom()) {
                this.spiderfy(layerId, cluster.properties.cluster_id);
              } else {
                this.map.easeTo({ center: cluster.geometry.coordinates, zoom });
              }
            }).catch((error) => {
              console.error('Error getting cluster expansion zoom:', error);
            });
          } else {
            this.spiderfy(layerId, cluster.properties.cluster_id);
          }
        }
      });

      if (this.options.onLeafHover) {
        this.map.on('mousemove', mapevents.mousemove = (e) => {
          const features = this.map.queryRenderedFeatures(e.point);
          const leaf = features.find(f => f.layer.id.includes(`${layerId}-spiderfy-leaf`));

          if (leaf?.source !== this.lastHoveredLeaf?.source) {
            if (leaf) {
              const feature = this.spiderifiedCluster?.leaves[leaf.layer.id.split('-spiderfy-leaf')[1]];
              this.options.onLeafHover(feature, e);
            } else {
              this.options.onLeafHover(null, e);
            }
          }
          this.lastHoveredLeaf = leaf;
        });
      }

      this.map.on('zoom', mapevents.zoom = async () => {
        if (!this.spiderifiedCluster) return;

        const currentCluster = this.spiderifiedCluster;
        const { maxLeaves } = this.options;

        const clustersOnMap = this.map.querySourceFeatures(layer.source, {
          sourceLayer: layerId,
        }).filter(feature => feature.properties.cluster);

        const sameClusterWithDifferentCoords = await findAsync(clustersOnMap, async (feature) => {
          const clusterId = feature.properties.cluster_id;
          const leaves = await getClusterLeavesAsync(source, clusterId, maxLeaves);
          return JSON.stringify(leaves) === JSON.stringify(currentCluster.leaves);
        });
        if (sameClusterWithDifferentCoords) {
          const { coordinates } = sameClusterWithDifferentCoords.geometry;
          this.spiderifiedCluster.cluster.geometry.coordinates = coordinates;
        } else {
          this._clearSpiderifiedCluster();
        }
      })

      this.map.on('zoomend', mapevents.zoomend = () => {
        this._updateSpiderifiedClusterCoords();
      })
    });
  }

  spiderfy(layerId, clusterId) {
    const { maxLeaves } = this.options;
    
    this._clearSpiderifiedCluster();
    this.spiderfyRequestId += 1;
    const requestId = this.spiderfyRequestId;

    const layer = this.map.getLayer(layerId);
    const source = this.map.getSource(layer.source);

    const features = this.map.querySourceFeatures(layer.source);
    const cluster = features.find(f => f.properties && f.properties.cluster_id === clusterId);

    const drawLeaves = (leaves) => {
      // a newer spiderfy or an unspiderfyAll happened while the leaves were loading
      if (requestId !== this.spiderfyRequestId || !this.map.getLayer(layerId)) return;
      this.spiderifiedCluster = { cluster, leaves };
      this._createSpiderfyLayers(layerId, leaves, cluster.geometry.coordinates);
    };

    if (source.getClusterLeaves.toString().includes('sendAsync')) {
      source.getClusterLeaves(clusterId, maxLeaves, 0).then(drawLeaves);
    } else {
      source.getClusterLeaves(clusterId, maxLeaves, 0, (error, leaves) => drawLeaves(leaves));
    }
  }

  unspiderfyAll() {
    Object.keys(this.mapevents).forEach(layerId => this._removeMapEvents(layerId));
    this.spiderfyRequestId += 1;
    this._clearSpiderifiedCluster();
  }

  _removeMapEvents(layerId) {
    const mapevents = this.mapevents[layerId];
    if (!mapevents) return;
    Object.keys(mapevents).forEach((type) => {
      this.map.off(type, mapevents[type]);
    });
    delete this.mapevents[layerId];
  }

  _calculatePointsInCircle(totalPoints) {
    const { leavesSeparation, leavesOffset } = this.options.circleOptions;
    const points = [];
    const theta = (Math.PI * 2) / totalPoints;
    let angle = theta;

    for (let i = 0; i < totalPoints; i += 1) {
      angle = theta * i;
      const x = leavesSeparation * Math.cos(angle) + leavesOffset[0];
      const y = leavesSeparation * Math.sin(angle) + leavesOffset[1];
      points.push([x, y]);
    }
    return points;
  }

  _calculatePointsInSpiral(totalPoints) {
    const {
      legLengthStart, legLengthFactor, leavesSeparation, leavesOffset,
    } = this.options.spiralOptions;
    const points = [];
    let legLength = legLengthStart;
    let angle = 0;

    for (let i = 0; i < totalPoints; i += 1) {
      angle += (leavesSeparation / legLength + i * 0.0005);
      const x = legLength * Math.cos(angle) + leavesOffset[0];
      const y = legLength * Math.sin(angle) + leavesOffset[1];
      points.push([x, y]);

      legLength += ((Math.PI * 2) * legLengthFactor) / angle;
    }
    return points;
  }

  _clearSpiderifiedCluster() {
    const layerIds = [...this.activeSpiderfyLayerIds];
    layerIds.forEach((layerId) => {
      if (this.map.getLayer(layerId)) {
        this.map.removeLayer(layerId);
      }
      if (this.map.getSource(layerId)) {
        this.map.removeSource(layerId);
      }
    });
    this.spiderifiedCluster = null;
    this.activeSpiderfyLayerIds = [];
  }
}

export default Spiderfy;
